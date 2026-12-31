import { and, desc, eq } from "drizzle-orm";
import type { PendingWriteDto, PendingWriteStatus } from "@lino/contracts";
import { type Db, type DbTransaction, mcpPendingWrites, withUserContext } from "@lino/db";
import { ApiError } from "./errors";
import { isExternalWrite, type McpWriteTool } from "./mcp/types";

type PendingRow = typeof mcpPendingWrites.$inferSelect;

export interface QueuePendingWriteParams {
  userId: string;
  tokenId: string | null;
  actorType: "mcp_client" | "gemini_assistant";
  actorLabel: string;
  toolName: string;
  input: Record<string, unknown>;
  summary: string;
  idempotencyKey: string;
}

export interface QueuePendingWriteOutcome {
  proposal: PendingWriteDto;
  replayed: boolean;
}

export interface ApprovePendingWriteOutcome {
  proposal: PendingWriteDto;
  result: unknown;
  replayed: boolean;
  auditLogId: string;
}

function toPendingWriteDto(row: PendingRow): PendingWriteDto {
  return {
    id: row.id,
    actorType: row.actorType as PendingWriteDto["actorType"],
    actorLabel: row.actorLabel,
    toolName: row.toolName,
    // jsonb solo entra por queuePendingWrite, que guarda un objeto JSON.
    inputJson: row.inputJson as PendingWriteDto["inputJson"],
    summary: row.summary,
    status: row.status as PendingWriteStatus,
    auditLogId: row.auditLogId,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}

async function findPending(tx: DbTransaction, proposalId: string): Promise<PendingRow> {
  const [row] = await tx.select().from(mcpPendingWrites).where(eq(mcpPendingWrites.id, proposalId)).limit(1);
  if (!row) throw new ApiError(404, "Propuesta no encontrada");
  return row;
}

function assertPending(row: PendingRow): void {
  if (row.status !== "pending") throw new ApiError(409, "La propuesta ya fue resuelta");
}

// Guarda una escritura a la espera de confirmación. La clave de idempotencia identifica la propuesta:
// reenviar la misma clave con la misma herramienta devuelve la propuesta existente.
export async function queuePendingWrite(
  tx: DbTransaction,
  params: QueuePendingWriteParams,
): Promise<QueuePendingWriteOutcome> {
  const [prior] = await tx
    .select()
    .from(mcpPendingWrites)
    .where(and(eq(mcpPendingWrites.userId, params.userId), eq(mcpPendingWrites.idempotencyKey, params.idempotencyKey)))
    .limit(1);

  if (prior) {
    if (prior.toolName !== params.toolName) {
      throw new ApiError(409, "Esa clave de idempotencia ya se usó para otra operación");
    }
    return { proposal: toPendingWriteDto(prior), replayed: true };
  }

  const [row] = await tx
    .insert(mcpPendingWrites)
    .values({
      userId: params.userId,
      tokenId: params.tokenId,
      actorType: params.actorType,
      actorLabel: params.actorLabel,
      toolName: params.toolName,
      inputJson: params.input,
      summary: params.summary,
      idempotencyKey: params.idempotencyKey,
    })
    .returning();
  if (!row) throw new Error("La inserción de la propuesta no devolvió filas");

  return { proposal: toPendingWriteDto(row), replayed: false };
}

export async function listPendingWrites(tx: DbTransaction, status?: PendingWriteStatus): Promise<PendingWriteDto[]> {
  const rows = await tx
    .select()
    .from(mcpPendingWrites)
    .where(status ? eq(mcpPendingWrites.status, status) : undefined)
    .orderBy(desc(mcpPendingWrites.createdAt));
  return rows.map(toPendingWriteDto);
}

// Ejecuta la escritura guardada y la marca como aprobada. Si falla, la transacción se revierte
// y la propuesta sigue pendiente. findWriteTool decide qué herramientas están habilitadas.
export async function approvePendingWrite(
  tx: DbTransaction,
  userId: string,
  proposalId: string,
  findWriteTool: (toolName: string) => McpWriteTool | undefined,
): Promise<ApprovePendingWriteOutcome> {
  const row = await findPending(tx, proposalId);
  assertPending(row);

  const tool = findWriteTool(row.toolName);
  if (!tool) throw new ApiError(409, "La herramienta de esta propuesta ya no está habilitada");
  // Las herramientas externas se aprueban con approveAnyPendingWrite, fuera de esta transacción.
  if (isExternalWrite(tool)) throw new ApiError(409, "Esta propuesta se aprueba fuera de la transacción");

  // Se vuelve a validar con el esquema actual, por si cambió desde que se propuso.
  const parsed = tool.inputSchema.safeParse(row.inputJson);
  if (!parsed.success) throw new ApiError(422, "La propuesta ya no cumple el esquema vigente");

  const outcome = await tool.execute(
    { tx, userId, actor: { actorType: row.actorType as PendingWriteDto["actorType"], actorLabel: row.actorLabel } },
    parsed.data,
  );

  const [updated] = await tx
    .update(mcpPendingWrites)
    .set({ status: "approved", auditLogId: outcome.auditLogId, decidedAt: new Date() })
    .where(eq(mcpPendingWrites.id, proposalId))
    .returning();
  if (!updated) throw new Error("La actualización de la propuesta no devolvió filas");

  return {
    proposal: toPendingWriteDto(updated),
    result: outcome.result,
    replayed: outcome.replayed,
    auditLogId: outcome.auditLogId,
  };
}

// Aprueba una propuesta de cualquier herramienta. Las herramientas con llamadas externas corren
// fuera de la transacción: primero se valida la propuesta, luego se ejecuta la escritura externa
// (que deja su bitácora) y por último se marca la propuesta como aprobada.
export async function approveAnyPendingWrite(
  db: Db,
  userId: string,
  proposalId: string,
  findWriteTool: (toolName: string) => McpWriteTool | undefined,
): Promise<ApprovePendingWriteOutcome> {
  const plan = await withUserContext(db, userId, async (tx) => {
    const row = await findPending(tx, proposalId);
    assertPending(row);
    const tool = findWriteTool(row.toolName);
    if (!tool) throw new ApiError(409, "La herramienta de esta propuesta ya no está habilitada");
    const parsed = tool.inputSchema.safeParse(row.inputJson);
    if (!parsed.success) throw new ApiError(422, "La propuesta ya no cumple el esquema vigente");
    return { tool, input: parsed.data, actor: { actorType: row.actorType as PendingWriteDto["actorType"], actorLabel: row.actorLabel } };
  });

  if (!isExternalWrite(plan.tool)) {
    return withUserContext(db, userId, (tx) => approvePendingWrite(tx, userId, proposalId, findWriteTool));
  }

  const outcome = await plan.tool.external.run(db, { userId, actor: plan.actor }, plan.input);

  return withUserContext(db, userId, async (tx) => {
    const [updated] = await tx
      .update(mcpPendingWrites)
      .set({ status: "approved", auditLogId: outcome.auditLogId, decidedAt: new Date() })
      .where(and(eq(mcpPendingWrites.id, proposalId), eq(mcpPendingWrites.status, "pending")))
      .returning();
    if (!updated) throw new ApiError(409, "La propuesta ya fue resuelta");

    return {
      proposal: toPendingWriteDto(updated),
      result: outcome.result,
      replayed: outcome.replayed,
      auditLogId: outcome.auditLogId,
    };
  });
}

export async function rejectPendingWrite(tx: DbTransaction, proposalId: string): Promise<PendingWriteDto> {
  const row = await findPending(tx, proposalId);
  assertPending(row);

  const [updated] = await tx
    .update(mcpPendingWrites)
    .set({ status: "rejected", decidedAt: new Date() })
    .where(eq(mcpPendingWrites.id, proposalId))
    .returning();
  if (!updated) throw new Error("La actualización de la propuesta no devolvió filas");

  return toPendingWriteDto(updated);
}

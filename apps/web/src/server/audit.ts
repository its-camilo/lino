import { and, desc, eq, isNull } from "drizzle-orm";
import type { AuditActorType, AuditLogDto } from "@lino/contracts";
import { auditLogs, type DbTransaction } from "@lino/db";
import { ApiError } from "./errors";

export type AuditEntityType =
  | "account"
  | "transaction"
  | "user_settings"
  | "audit_log"
  | "integration"
  | "pending_item"
  | "credit_score";

// Quién hace la escritura. La UI es el valor por defecto.
export interface AuditActor {
  actorType: AuditActorType;
  actorLabel: string;
}

export interface WriteContext extends Partial<AuditActor> {
  userId: string;
  toolName: string;
  entityType: AuditEntityType;
  idempotencyKey: string;
}

export interface WriteOutcome<T> {
  result: T;
  entityId: string;
  // Estado previo completo. Lo usa la bitácora para revertir.
  before: unknown;
}

export interface WriteResult<T> {
  result: T;
  replayed: boolean;
  auditLogId: string;
}

export interface PriorWrite {
  id: string;
  toolName: string | null;
  afterJson: unknown;
}

// Entrada previa con la misma clave de idempotencia del usuario de la transacción.
export async function findPriorWrite(tx: DbTransaction, userId: string, idempotencyKey: string): Promise<PriorWrite | undefined> {
  const [prior] = await tx
    .select({ id: auditLogs.id, toolName: auditLogs.toolName, afterJson: auditLogs.afterJson })
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, userId), eq(auditLogs.idempotencyKey, idempotencyKey)))
    .limit(1);
  return prior;
}

// Devuelve el resultado guardado de una escritura ya hecha. Falla si la clave se usó para otra herramienta.
export function replayWrite<T>(prior: PriorWrite, toolName: string): WriteResult<T> {
  if (prior.toolName !== toolName) {
    throw new ApiError(409, "Esa clave de idempotencia ya se usó para otra operación");
  }
  const stored = prior.afterJson as { result: T } | null;
  if (!stored) throw new ApiError(409, "La operación anterior no tiene resultado guardado");
  return { result: stored.result, replayed: true, auditLogId: prior.id };
}

// Ejecuta una escritura una sola vez por (usuario, clave de idempotencia).
// Un reintento con la misma clave devuelve el resultado guardado sin escribir de nuevo.
// Todo ocurre dentro de la transacción que ya fijó el usuario para RLS.
export async function idempotentWrite<T>(
  tx: DbTransaction,
  ctx: WriteContext,
  run: () => Promise<WriteOutcome<T>>,
): Promise<WriteResult<T>> {
  const prior = await findPriorWrite(tx, ctx.userId, ctx.idempotencyKey);
  if (prior) return replayWrite<T>(prior, ctx.toolName);

  const outcome = await run();

  const [inserted] = await tx
    .insert(auditLogs)
    .values({
      userId: ctx.userId,
      actorType: ctx.actorType ?? "ui",
      actorLabel: ctx.actorLabel ?? "web",
      toolName: ctx.toolName,
      entityType: ctx.entityType,
      entityId: outcome.entityId,
      beforeJson: outcome.before ?? null,
      afterJson: { result: outcome.result },
      idempotencyKey: ctx.idempotencyKey,
      confirmedAt: new Date(),
    })
    .returning({ id: auditLogs.id });
  if (!inserted) throw new Error("La inserción en la bitácora no devolvió filas");

  return { result: outcome.result, replayed: false, auditLogId: inserted.id };
}

// Registra un hecho sin resultado reutilizable, como un fallo de sincronización. No lleva clave
// de idempotencia: un reintento debe poder ejecutarse de verdad, no devolver el error guardado.
export async function recordAuditFact(
  tx: DbTransaction,
  fact: { userId: string; actor: AuditActor; toolName: string; entityType: AuditEntityType; entityId: string | null; after: unknown },
): Promise<void> {
  await tx.insert(auditLogs).values({
    userId: fact.userId,
    actorType: fact.actor.actorType,
    actorLabel: fact.actor.actorLabel,
    toolName: fact.toolName,
    entityType: fact.entityType,
    entityId: fact.entityId,
    afterJson: fact.after,
    confirmedAt: new Date(),
  });
}

type AuditRow = typeof auditLogs.$inferSelect;

function toAuditLogDto(row: AuditRow): AuditLogDto {
  return {
    id: row.id,
    actorType: row.actorType as AuditActorType,
    actorLabel: row.actorLabel,
    toolName: row.toolName,
    entityType: row.entityType,
    entityId: row.entityId,
    // jsonb solo entra por las escrituras de este módulo, que guardan JSON válido.
    beforeJson: row.beforeJson as AuditLogDto["beforeJson"],
    afterJson: row.afterJson as AuditLogDto["afterJson"],
    idempotencyKey: row.idempotencyKey,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    revertedAt: row.revertedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

// Bitácora del usuario de la transacción, del registro más reciente al más antiguo.
export async function listAuditLogs(
  tx: DbTransaction,
  options: { limit?: number; includeReverted?: boolean } = {},
): Promise<AuditLogDto[]> {
  const rows = await tx
    .select()
    .from(auditLogs)
    .where(options.includeReverted === false ? isNull(auditLogs.revertedAt) : undefined)
    .orderBy(desc(auditLogs.createdAt))
    .limit(options.limit ?? 50);
  return rows.map(toAuditLogDto);
}

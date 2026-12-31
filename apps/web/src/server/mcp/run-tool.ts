import { type McpScope, IdempotencyKeySchema } from "@lino/contracts";
import { type Db, type DbTransaction, withUserContext } from "@lino/db";
import type { AuditActor, WriteResult } from "../audit";
import { ApiError } from "../errors";
import { queuePendingWrite, type QueuePendingWriteOutcome } from "../pending-writes";
import { readAiConfirmWrites } from "../settings";
import { isExternalWrite, type McpTool, type McpWriteTool } from "./types";

export interface McpCaller {
  userId: string;
  // null con OAuth: la escritura pendiente no apunta a un token personal.
  tokenId: string | null;
  label: string;
  scopes: McpScope[];
}

export const CONFIRMATION_MESSAGE =
  "La escritura quedó pendiente de confirmación. Confirmala o recházala desde Perfil → Pendientes.";

function appliedReply(outcome: WriteResult<unknown>) {
  return {
    status: "applied",
    replayed: outcome.replayed,
    auditLogId: outcome.auditLogId,
    result: outcome.result,
  };
}

// Respuesta de una propuesta: aplicada si ya existía aplicada, rechazada o pendiente.
function proposalReply({ proposal, replayed }: QueuePendingWriteOutcome) {
  if (proposal.status === "approved") {
    return { status: "applied", proposalId: proposal.id, replayed: true, auditLogId: proposal.auditLogId };
  }
  if (proposal.status === "rejected") {
    return { status: "rejected", proposalId: proposal.id, replayed };
  }
  return {
    status: "pending_confirmation",
    proposalId: proposal.id,
    summary: proposal.summary,
    message: CONFIRMATION_MESSAGE,
    replayed,
  };
}

function queueProposal(tx: DbTransaction, caller: McpCaller, tool: McpWriteTool, input: Record<string, unknown>) {
  const key = IdempotencyKeySchema.safeParse(input["idempotencyKey"]);
  if (!key.success) throw new ApiError(400, "Datos inválidos", ["idempotencyKey: clave obligatoria"]);

  return queuePendingWrite(tx, {
    userId: caller.userId,
    tokenId: caller.tokenId,
    actorType: "mcp_client",
    actorLabel: caller.label,
    toolName: tool.name,
    input,
    summary: tool.summarize(input),
    idempotencyKey: key.data,
  });
}

// Ejecuta una herramienta con el usuario del token. Las escrituras pasan por la confirmación
// si el usuario la pidió. La respuesta es un objeto que el servidor MCP envía como texto JSON.
export async function runMcpTool(db: Db, tool: McpTool, caller: McpCaller, args: unknown): Promise<unknown> {
  const parsed = tool.inputSchema.safeParse(args);
  if (!parsed.success) {
    throw new ApiError(400, "Datos inválidos", parsed.error.issues.map((issue) => issue.message));
  }
  const input = parsed.data;
  const actor: AuditActor = { actorType: "mcp_client", actorLabel: caller.label };

  if (tool.scope === "lino:read") {
    return withUserContext(db, caller.userId, (tx) => tool.execute({ tx, userId: caller.userId, actor }, input));
  }

  // Escritura con llamadas externas: la consulta de confirmación y la sincronización van en
  // transacciones separadas, así la API externa no retiene una transacción abierta.
  if (isExternalWrite(tool)) {
    const confirm = await withUserContext(db, caller.userId, (tx) => readAiConfirmWrites(tx, caller.userId));
    if (!confirm) return appliedReply(await tool.external.run(db, { userId: caller.userId, actor }, input));
    const outcome = await withUserContext(db, caller.userId, (tx) => queueProposal(tx, caller, tool, input));
    return proposalReply(outcome);
  }

  return withUserContext(db, caller.userId, async (tx) => {
    const context = { tx, userId: caller.userId, actor };
    const confirm = await readAiConfirmWrites(tx, caller.userId);
    if (!confirm) return appliedReply(await tool.execute(context, input));
    return proposalReply(await queueProposal(tx, caller, tool, input));
  });
}

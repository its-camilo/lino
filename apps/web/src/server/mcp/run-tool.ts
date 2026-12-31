import { type McpScope, IdempotencyKeySchema } from "@lino/contracts";
import { type Db, withUserContext } from "@lino/db";
import type { AuditActor } from "../audit";
import { ApiError } from "../errors";
import { queuePendingWrite } from "../pending-writes";
import { readAiConfirmWrites } from "../settings";
import type { McpTool } from "./types";

export interface McpCaller {
  userId: string;
  // null con OAuth: la escritura pendiente no apunta a un token personal.
  tokenId: string | null;
  label: string;
  scopes: McpScope[];
}

export const CONFIRMATION_MESSAGE =
  "La escritura quedó pendiente de confirmación. Confirmala o recházala desde Perfil → Pendientes.";

// Ejecuta una herramienta con el usuario del token. Las escrituras pasan por la confirmación
// si el usuario la pidió. La respuesta es un objeto que el servidor MCP envía como texto JSON.
export async function runMcpTool(db: Db, tool: McpTool, caller: McpCaller, args: unknown): Promise<unknown> {
  const parsed = tool.inputSchema.safeParse(args);
  if (!parsed.success) {
    throw new ApiError(400, "Datos inválidos", parsed.error.issues.map((issue) => issue.message));
  }
  const input = parsed.data;
  const actor: AuditActor = { actorType: "mcp_client", actorLabel: caller.label };

  return withUserContext(db, caller.userId, async (tx) => {
    const context = { tx, userId: caller.userId, actor };
    if (tool.scope === "lino:read") return tool.execute(context, input);

    const confirm = await readAiConfirmWrites(tx, caller.userId);
    if (!confirm) {
      const outcome = await tool.execute(context, input);
      return {
        status: "applied",
        replayed: outcome.replayed,
        auditLogId: outcome.auditLogId,
        result: outcome.result,
      };
    }

    const key = IdempotencyKeySchema.safeParse(input["idempotencyKey"]);
    if (!key.success) throw new ApiError(400, "Datos inválidos", ["idempotencyKey: clave obligatoria"]);

    const { proposal, replayed } = await queuePendingWrite(tx, {
      userId: caller.userId,
      tokenId: caller.tokenId,
      actorType: "mcp_client",
      actorLabel: caller.label,
      toolName: tool.name,
      input,
      summary: tool.summarize(input),
      idempotencyKey: key.data,
    });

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
  });
}

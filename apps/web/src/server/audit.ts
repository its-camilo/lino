import { and, eq } from "drizzle-orm";
import { auditLogs, type DbTransaction } from "@lino/db";
import { ApiError } from "./errors";

export interface WriteContext {
  userId: string;
  toolName: string;
  entityType: "account" | "transaction" | "user_settings";
  idempotencyKey: string;
}

export interface WriteOutcome<T> {
  result: T;
  entityId: string;
  // Estado previo. Lo usa la bitácora para revertir (M2).
  before: unknown;
}

// Ejecuta una escritura una sola vez por (usuario, clave de idempotencia).
// Un reintento con la misma clave devuelve el resultado guardado sin escribir de nuevo.
// Todo ocurre dentro de la transacción que ya fijó el usuario para RLS.
export async function idempotentWrite<T>(
  tx: DbTransaction,
  ctx: WriteContext,
  run: () => Promise<WriteOutcome<T>>,
): Promise<{ result: T; replayed: boolean }> {
  const [prior] = await tx
    .select({ toolName: auditLogs.toolName, afterJson: auditLogs.afterJson })
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, ctx.userId), eq(auditLogs.idempotencyKey, ctx.idempotencyKey)))
    .limit(1);

  if (prior) {
    if (prior.toolName !== ctx.toolName) {
      throw new ApiError(409, "Esa clave de idempotencia ya se usó para otra operación");
    }
    const stored = prior.afterJson as { result: T } | null;
    if (!stored) throw new ApiError(409, "La operación anterior no tiene resultado guardado");
    return { result: stored.result, replayed: true };
  }

  const outcome = await run();

  await tx.insert(auditLogs).values({
    userId: ctx.userId,
    actorType: "ui",
    actorLabel: "web",
    toolName: ctx.toolName,
    entityType: ctx.entityType,
    entityId: outcome.entityId,
    beforeJson: outcome.before ?? null,
    afterJson: { result: outcome.result },
    idempotencyKey: ctx.idempotencyKey,
    confirmedAt: new Date(),
  });

  return { result: outcome.result, replayed: false };
}

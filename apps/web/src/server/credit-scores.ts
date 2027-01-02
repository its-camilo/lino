import { and, asc, eq } from "drizzle-orm";
import {
  CREDIT_SCORE_DEFAULT_SOURCE,
  type CreditScoreDto,
  type CreditScoreSummaryDto,
  type DeleteCreditScoreMcpInput,
  type UpsertCreditScoreMcpInput,
} from "@lino/contracts";
import { orderCreditScoreEntries, summarizeCreditScores } from "@lino/core";
import { creditScores, type DbTransaction } from "@lino/db";
import { type AuditActor, idempotentWrite, type WriteOutcome, type WriteResult } from "./audit";
import { ApiError } from "./errors";

type CreditScoreRow = typeof creditScores.$inferSelect;

export function toCreditScoreDto(row: CreditScoreRow): CreditScoreDto {
  return {
    id: row.id,
    score: row.score,
    recordedOn: row.recordedOn,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// Historial del usuario en orden cronológico, con la entrada actual, la anterior y el cambio entre ambas.
export async function listCreditScores(tx: DbTransaction, userId: string): Promise<CreditScoreSummaryDto> {
  const rows = await tx.select().from(creditScores).where(eq(creditScores.userId, userId)).orderBy(asc(creditScores.recordedOn), asc(creditScores.createdAt), asc(creditScores.id));
  const entries = orderCreditScoreEntries(rows.map(toCreditScoreDto));
  return { entries, ...summarizeCreditScores(entries) };
}

async function findOwnRow(tx: DbTransaction, userId: string, id: string): Promise<CreditScoreRow> {
  const [row] = await tx
    .select()
    .from(creditScores)
    .where(and(eq(creditScores.id, id), eq(creditScores.userId, userId)))
    .limit(1)
    .for("update");
  if (!row) throw new ApiError(404, "Registro de puntaje no encontrado");
  return row;
}

// Crea una entrada si no llega id y la edita si llega. Solo cambian los campos enviados.
async function upsertRecord(
  tx: DbTransaction,
  userId: string,
  input: UpsertCreditScoreMcpInput,
): Promise<WriteOutcome<CreditScoreDto>> {
  if (input.id === undefined) {
    if (input.score === undefined || input.recordedOn === undefined) {
      throw new ApiError(422, "Para crear un puntaje faltan el valor y la fecha");
    }
    const [row] = await tx
      .insert(creditScores)
      .values({
        userId,
        score: input.score,
        recordedOn: input.recordedOn,
        source: input.source ?? CREDIT_SCORE_DEFAULT_SOURCE,
      })
      .returning();
    if (!row) throw new Error("La inserción del puntaje no devolvió filas");
    return { result: toCreditScoreDto(row), entityId: row.id, before: null };
  }

  const existing = await findOwnRow(tx, userId, input.id);
  const before = toCreditScoreDto(existing);
  const [row] = await tx
    .update(creditScores)
    .set({
      ...(input.score !== undefined ? { score: input.score } : {}),
      ...(input.recordedOn !== undefined ? { recordedOn: input.recordedOn } : {}),
      ...(input.source !== undefined ? { source: input.source } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(creditScores.id, input.id), eq(creditScores.userId, userId)))
    .returning();
  if (!row) throw new ApiError(404, "Registro de puntaje no encontrado");
  return { result: toCreditScoreDto(row), entityId: row.id, before };
}

// Alta o edición de un puntaje. Con la misma clave de idempotencia, un reintento no duplica nada.
export function upsertCreditScore(
  tx: DbTransaction,
  userId: string,
  input: UpsertCreditScoreMcpInput,
  actor?: AuditActor,
): Promise<WriteResult<CreditScoreDto>> {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "credit_scores.upsert", entityType: "credit_score", idempotencyKey: input.idempotencyKey },
    () => upsertRecord(tx, userId, input),
  );
}

export function deleteCreditScore(
  tx: DbTransaction,
  userId: string,
  input: DeleteCreditScoreMcpInput,
  actor?: AuditActor,
): Promise<WriteResult<{ deleted: true; id: string }>> {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "credit_scores.delete", entityType: "credit_score", idempotencyKey: input.idempotencyKey },
    async () => {
      const existing = await findOwnRow(tx, userId, input.id);
      await tx.delete(creditScores).where(and(eq(creditScores.id, input.id), eq(creditScores.userId, userId)));
      return { result: { deleted: true, id: input.id }, entityId: existing.id, before: toCreditScoreDto(existing) };
    },
  );
}

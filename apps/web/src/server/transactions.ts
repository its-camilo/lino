import { and, desc, inArray, isNull, eq } from "drizzle-orm";
import type { CreateTransactionInput, CurrencyCode, Transaction, TransactionType } from "@lino/contracts";
import { accounts, transactions, type DbTransaction } from "@lino/db";
import { idempotentWrite } from "./audit";
import { toMoney } from "./accounts";
import { ApiError } from "./errors";
import { type MovementAccount, planMovement } from "./movements";

type TransactionRow = typeof transactions.$inferSelect;

function toTransactionDto(row: TransactionRow): Transaction {
  return {
    id: row.id,
    type: row.type as TransactionType,
    amount: row.amount,
    currency: row.currency as CurrencyCode,
    fxRateToNative: row.fxRateToNative,
    occurredAt: row.occurredAt.toISOString(),
    description: row.description,
    category: row.category,
    fromAccountId: row.fromAccountId,
    toAccountId: row.toAccountId,
    counterparty: row.counterparty,
    supportUrl: row.supportUrl,
    taxCategory: row.taxCategory,
    transferGroupId: row.transferGroupId,
    source: row.source as Transaction["source"],
    externalId: row.externalId,
  };
}

export async function listTransactions(tx: DbTransaction, limit: number): Promise<Transaction[]> {
  const rows = await tx
    .select()
    .from(transactions)
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(limit);
  return rows.map(toTransactionDto);
}

// Registra el movimiento y actualiza los saldos de sus cuentas en la misma transacción.
export function createTransaction(tx: DbTransaction, userId: string, input: CreateTransactionInput) {
  return idempotentWrite(
    tx,
    { userId, toolName: "transactions.create", entityType: "transaction", idempotencyKey: input.idempotencyKey },
    async () => {
      const ids = [input.fromAccountId, input.toAccountId].filter((id): id is string => Boolean(id));
      const rows = ids.length
        ? await tx
            .select()
            .from(accounts)
            .where(and(inArray(accounts.id, ids), isNull(accounts.archivedAt)))
        : [];
      const byId = new Map(rows.map((row) => [row.id, row]));

      const toState = (id: string | null | undefined): MovementAccount | undefined => {
        if (!id) return undefined;
        const row = byId.get(id);
        if (!row) throw new ApiError(422, "Una cuenta del movimiento no existe o está archivada");
        return {
          id: row.id,
          currency: row.currency,
          isLiability: row.isLiability,
          ownBalance: row.ownBalance,
          currentDebt: row.currentDebt,
        };
      };

      const from = toState(input.fromAccountId);
      const to = toState(input.toAccountId);
      const changes = planMovement(
        {
          type: input.type,
          amount: input.amount,
          currency: input.currency,
          fromAccountId: input.fromAccountId ?? null,
          toAccountId: input.toAccountId ?? null,
        },
        from,
        to,
      );

      const balancesBefore = rows.map((row) => ({
        accountId: row.id,
        ownBalance: row.ownBalance,
        currentDebt: row.currentDebt,
      }));

      for (const change of changes) {
        await tx
          .update(accounts)
          .set({
            ownBalance: change.ownBalance,
            ...(change.currentDebt !== null ? { currentDebt: change.currentDebt } : {}),
            updatedAt: new Date(),
          })
          .where(eq(accounts.id, change.accountId));
      }

      const [row] = await tx
        .insert(transactions)
        .values({
          userId,
          type: input.type,
          amount: toMoney(input.amount),
          currency: input.currency,
          fxRateToNative: input.fxRateToNative ?? null,
          occurredAt: new Date(input.occurredAt),
          description: input.description ?? null,
          category: input.category ?? null,
          fromAccountId: input.fromAccountId ?? null,
          toAccountId: input.toAccountId ?? null,
          counterparty: input.counterparty ?? null,
          supportUrl: input.supportUrl ?? null,
          taxCategory: input.taxCategory ?? null,
          source: "manual",
        })
        .returning();
      if (!row) throw new Error("La inserción del movimiento no devolvió filas");

      return { result: toTransactionDto(row), entityId: row.id, before: { accounts: balancesBefore } };
    },
  );
}

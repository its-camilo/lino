import { and, desc, eq, gte, ilike, inArray, isNull, lt, or, type SQL } from "drizzle-orm";
import {
  type CreateTransactionInput,
  CreateTransactionInputSchema,
  type CurrencyCode,
  type ListTransactionsFilter,
  type Transaction,
  type TransactionType,
  type UpdateTransactionInput,
} from "@lino/contracts";
import { dec, MONEY_SCALE, sub, toFixed } from "@lino/core";
import { accounts, type DbTransaction, transactions } from "@lino/db";
import { type AuditActor, idempotentWrite, type WriteOutcome, type WriteResult } from "./audit";
import { assertManualAccount, toMoney } from "./accounts";
import { ApiError } from "./errors";
import { type BalanceChange, type MovementAccount, type MovementInput, planMovement } from "./movements";

type TransactionRow = typeof transactions.$inferSelect;
type AccountRow = typeof accounts.$inferSelect;

const MS_PER_DAY = 86_400_000;

// Saldos de una cuenta antes de un movimiento. Son el "antes" de la bitácora.
export interface BalanceSnapshot {
  accountId: string;
  ownBalance: string;
  currentDebt: string | null;
}

// Fila completa de un movimiento sin id, usuario ni fecha de creación.
export interface TransactionSnapshot {
  type: string;
  amount: string;
  currency: string;
  fxRateToNative: string | null;
  occurredAt: string;
  description: string | null;
  category: string | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  counterparty: string | null;
  supportUrl: string | null;
  taxCategory: string | null;
  transferGroupId: string | null;
  source: string;
  externalId: string | null;
}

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

function toTransactionSnapshot(row: TransactionRow): TransactionSnapshot {
  return {
    type: row.type,
    amount: row.amount,
    currency: row.currency,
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
    source: row.source,
    externalId: row.externalId,
  };
}

function toBalanceSnapshots(rows: AccountRow[]): BalanceSnapshot[] {
  return rows.map((row) => ({ accountId: row.id, ownBalance: row.ownBalance, currentDebt: row.currentDebt }));
}

function toMovementAccount(row: AccountRow): MovementAccount {
  return {
    id: row.id,
    currency: row.currency,
    isLiability: row.isLiability,
    ownBalance: row.ownBalance,
    currentDebt: row.currentDebt,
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

// Escapa los comodines de LIKE para que la búsqueda sea texto literal.
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// Medianoche de un día civil de Bogotá (sin horario de verano).
function bogotaDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00-05:00`);
}

// Movimientos filtrados. Las fechas son días civiles de Bogotá e incluyen ambos extremos.
export async function listTransactionsFiltered(
  tx: DbTransaction,
  filters: ListTransactionsFilter,
): Promise<Transaction[]> {
  const conditions: SQL[] = [];

  if (filters.accountId) {
    const onAccount = or(
      eq(transactions.fromAccountId, filters.accountId),
      eq(transactions.toAccountId, filters.accountId),
    );
    if (onAccount) conditions.push(onAccount);
  }
  if (filters.type) conditions.push(eq(transactions.type, filters.type));
  if (filters.category) conditions.push(eq(transactions.category, filters.category));
  if (filters.from) conditions.push(gte(transactions.occurredAt, new Date(bogotaDayStart(filters.from))));
  if (filters.to) {
    conditions.push(lt(transactions.occurredAt, new Date(bogotaDayStart(filters.to) + MS_PER_DAY)));
  }
  if (filters.search) {
    const pattern = `%${escapeLike(filters.search)}%`;
    const match = or(ilike(transactions.description, pattern), ilike(transactions.counterparty, pattern));
    if (match) conditions.push(match);
  }

  const rows = await tx
    .select()
    .from(transactions)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(filters.limit);
  return rows.map(toTransactionDto);
}

// Registra el movimiento y actualiza los saldos de sus cuentas en la misma transacción.
export function createTransaction(
  tx: DbTransaction,
  userId: string,
  input: CreateTransactionInput,
  actor?: AuditActor,
) {
  return idempotentWrite(
    tx,
    {
      ...actor,
      userId,
      toolName: "transactions.create",
      entityType: "transaction",
      idempotencyKey: input.idempotencyKey,
    },
    async () => {
      const ids = [input.fromAccountId, input.toAccountId].filter((id): id is string => Boolean(id));
      // Bloqueo en orden de id (igual que el job de rendimientos) para que dos escrituras no se bloqueen en cruz.
      const rows = ids.length
        ? await tx
            .select()
            .from(accounts)
            .where(and(inArray(accounts.id, ids), isNull(accounts.archivedAt)))
            .orderBy(accounts.id)
            .for("update")
        : [];
      // Un movimiento a mano dejaría un saldo que la próxima sincronización pisaría.
      for (const row of rows) assertManualAccount(row);
      const byId = new Map(rows.map((row) => [row.id, row]));

      const toState = (id: string | null | undefined): MovementAccount | undefined => {
        if (!id) return undefined;
        const row = byId.get(id);
        if (!row) throw new ApiError(422, "Una cuenta del movimiento no existe o está archivada");
        return toMovementAccount(row);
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

      const balancesBefore = toBalanceSnapshots(rows);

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

// Movimiento con los campos que llegaron en la edición y los guardados en el resto.
function mergeTransaction(row: TransactionRow, input: UpdateTransactionInput) {
  return {
    type: input.type ?? (row.type as TransactionType),
    amount: input.amount ?? row.amount,
    currency: input.currency ?? row.currency,
    fxRateToNative: input.fxRateToNative !== undefined ? input.fxRateToNative : row.fxRateToNative,
    occurredAt: input.occurredAt ?? row.occurredAt.toISOString(),
    description: input.description !== undefined ? input.description : row.description,
    category: input.category !== undefined ? input.category : row.category,
    fromAccountId: input.fromAccountId !== undefined ? input.fromAccountId : row.fromAccountId,
    toAccountId: input.toAccountId !== undefined ? input.toAccountId : row.toAccountId,
    counterparty: input.counterparty !== undefined ? input.counterparty : row.counterparty,
    supportUrl: input.supportUrl !== undefined ? input.supportUrl : row.supportUrl,
    taxCategory: input.taxCategory !== undefined ? input.taxCategory : row.taxCategory,
  };
}

type MergedTransaction = ReturnType<typeof mergeTransaction>;

// Movimiento que deshace el efecto de uno guardado. Ej.: el inverso de un gasto es un ingreso en la misma cuenta.
function inverseOf(row: TransactionRow): MovementInput {
  const base = { amount: row.amount, currency: row.currency };
  switch (row.type) {
    case "income":
    case "yield":
      return { ...base, type: "expense", fromAccountId: row.toAccountId, toAccountId: null };
    case "expense":
    case "fee":
      return { ...base, type: "income", fromAccountId: null, toAccountId: row.fromAccountId };
    case "transfer":
      return { ...base, type: "transfer", fromAccountId: row.toAccountId, toAccountId: row.fromAccountId };
    case "valuation_adjustment":
      return {
        ...base,
        amount: toFixed(sub(dec("0"), dec(row.amount)), MONEY_SCALE),
        type: "valuation_adjustment",
        fromAccountId: null,
        toAccountId: row.toAccountId,
      };
    default:
      throw new Error(`Tipo de movimiento desconocido: ${row.type}`);
  }
}

// Edita un movimiento: deshace su efecto en los saldos, aplica el nuevo con planMovement
// y guarda el movimiento completo previo para revertir.
export function updateTransaction(
  tx: DbTransaction,
  userId: string,
  transactionId: string,
  input: UpdateTransactionInput,
  actor?: AuditActor,
): Promise<WriteResult<Transaction>> {
  return idempotentWrite(
    tx,
    {
      ...actor,
      userId,
      toolName: "transactions.update",
      entityType: "transaction",
      idempotencyKey: input.idempotencyKey,
    },
    async (): Promise<WriteOutcome<Transaction>> => {
      // Bloquea el movimiento antes de leer sus cuentas: dos ediciones del mismo movimiento no deshacen dos veces.
      const [row] = await tx.select().from(transactions).where(eq(transactions.id, transactionId)).limit(1).for("update");
      if (!row) throw new ApiError(404, "Movimiento no encontrado");

      const merged: MergedTransaction = mergeTransaction(row, input);
      // Las reglas de creación validan el movimiento completo, con el tipo y el monto efectivos.
      const valid = CreateTransactionInputSchema.safeParse({ ...merged, idempotencyKey: input.idempotencyKey });
      if (!valid.success) throw new ApiError(422, valid.error.issues[0]?.message ?? "Movimiento inválido");

      const oldIds = [row.fromAccountId, row.toAccountId];
      const newIds = [merged.fromAccountId, merged.toAccountId];
      const ids = [...new Set([...oldIds, ...newIds].filter((id): id is string => Boolean(id)))];

      // Cuentas bloqueadas en orden de id: leen el saldo vigente y no se pierde un cambio del job o de otra escritura.
      const affected = ids.length
        ? await tx.select().from(accounts).where(inArray(accounts.id, ids)).orderBy(accounts.id).for("update")
        : [];
      if (affected.length !== ids.length) throw new ApiError(422, "Una cuenta del movimiento no existe");
      for (const account of affected) assertManualAccount(account);
      const newIdSet = new Set(newIds.filter((id): id is string => Boolean(id)));
      for (const account of affected) {
        if (newIdSet.has(account.id) && account.archivedAt) {
          throw new ApiError(422, "Una cuenta del movimiento no existe o está archivada");
        }
      }

      const before = {
        transaction: toTransactionSnapshot(row),
        accounts: toBalanceSnapshots(affected),
      };

      // Estado de cada cuenta mientras se aplican el efecto inverso y el nuevo.
      const state = new Map(affected.map((account) => [account.id, toMovementAccount(account)]));
      const apply = (changes: BalanceChange[]) => {
        for (const change of changes) {
          const current = state.get(change.accountId);
          if (!current) throw new Error(`Falta el estado de la cuenta ${change.accountId}`);
          state.set(change.accountId, {
            ...current,
            ownBalance: change.ownBalance,
            currentDebt: change.currentDebt ?? current.currentDebt,
          });
        }
      };
      const stateOf = (id: string | null | undefined) => (id ? state.get(id) : undefined);

      const undo = inverseOf(row);
      apply(planMovement(undo, stateOf(undo.fromAccountId), stateOf(undo.toAccountId)));

      apply(
        planMovement(
          {
            type: merged.type,
            amount: merged.amount,
            currency: merged.currency,
            fromAccountId: merged.fromAccountId,
            toAccountId: merged.toAccountId,
          },
          stateOf(merged.fromAccountId),
          stateOf(merged.toAccountId),
        ),
      );

      for (const account of state.values()) {
        await tx
          .update(accounts)
          .set({ ownBalance: account.ownBalance, currentDebt: account.currentDebt, updatedAt: new Date() })
          .where(eq(accounts.id, account.id));
      }

      const [updated] = await tx
        .update(transactions)
        .set({
          type: merged.type,
          amount: toMoney(merged.amount),
          currency: merged.currency,
          fxRateToNative: merged.fxRateToNative ?? null,
          occurredAt: new Date(merged.occurredAt),
          description: merged.description ?? null,
          category: merged.category ?? null,
          fromAccountId: merged.fromAccountId ?? null,
          toAccountId: merged.toAccountId ?? null,
          counterparty: merged.counterparty ?? null,
          supportUrl: merged.supportUrl ?? null,
          taxCategory: merged.taxCategory ?? null,
        })
        .where(eq(transactions.id, transactionId))
        .returning();
      if (!updated) throw new Error("La actualización del movimiento no devolvió filas");

      return { result: toTransactionDto(updated), entityId: transactionId, before };
    },
  );
}


import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { UserSettings } from "@lino/contracts";
import { add, dec, type Dec, toFixed } from "@lino/core";
import { accounts, auditLogs, cdts, type DbTransaction, transactions, userSettings } from "@lino/db";
import { type AuditActor, idempotentWrite } from "./audit";
import { type AccountSnapshot, type ReorderResult, type ReorderSnapshot, restoreAccountOrder, restoreAccountSnapshot } from "./accounts";
import { ACCRUAL_TOOL, type AccrualSnapshot, sameAccrualState } from "./accrual";
import { ApiError } from "./errors";
import type { BalanceSnapshot, TransactionSnapshot } from "./transactions";

type AuditRow = typeof auditLogs.$inferSelect;

// Operaciones que crean una cuenta. Con before === null, revertir borra la cuenta.
const ACCOUNT_CREATION = new Set(["accounts.create", "accounts.upsert", "cdts.upsert"]);
// Operaciones que cambian una cuenta o su CDT. Revertir restaura el snapshot previo.
const ACCOUNT_UPDATE = new Set([
  "accounts.update",
  "accounts.upsert",
  "cdts.upsert",
  "accounts.update_balance",
  "accounts.update_card_debt",
  "accounts.archive",
]);

interface TransactionCreateBefore {
  accounts: BalanceSnapshot[];
}

interface TransactionUpdateBefore extends TransactionCreateBefore {
  transaction: TransactionSnapshot;
}

function requireEntityId(entry: AuditRow): string {
  if (!entry.entityId) throw new ApiError(409, "La entrada de bitácora no identifica su registro");
  return entry.entityId;
}

// Borra una cuenta creada. Si tiene movimientos o subcuentas, la reversión se rechaza con un mensaje claro.
async function deleteCreatedAccount(tx: DbTransaction, accountId: string): Promise<void> {
  const [account] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).limit(1);
  if (!account) throw new ApiError(409, "La cuenta creada ya no existe");

  const [movement] = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(or(eq(transactions.fromAccountId, accountId), eq(transactions.toAccountId, accountId)))
    .limit(1);
  if (movement) {
    throw new ApiError(409, "La cuenta tiene movimientos. Revierte o borra esos movimientos antes de revertir su creación");
  }

  const [child] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.parentId, accountId)).limit(1);
  if (child) throw new ApiError(409, "La cuenta tiene subcuentas. Revierte o mueve esas subcuentas primero");

  await tx.delete(accounts).where(eq(accounts.id, accountId));
}

// Rendimientos diarios que una cuenta acumuló después de `since` y que siguen vigentes.
async function accruedInterestSince(tx: DbTransaction, userId: string, accountId: string, since: Date): Promise<Dec> {
  const entries = await tx
    .select({ afterJson: auditLogs.afterJson })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.userId, userId),
        eq(auditLogs.toolName, ACCRUAL_TOOL),
        eq(auditLogs.entityId, accountId),
        gt(auditLogs.createdAt, since),
        isNull(auditLogs.revertedAt),
      ),
    );
  // Los intereses ya son saldo: se suman al valor previo para no perderlos al deshacer el movimiento.
  return entries.reduce((acc, entry) => {
    const interest = (entry.afterJson as { interest?: string } | null)?.interest ?? "0";
    return add(acc, dec(interest));
  }, dec("0"));
}

// Devuelve los saldos de cada cuenta del movimiento a su valor previo. Los rendimientos acumulados
// después del movimiento se conservan sumándolos al valor previo.
async function restoreBalances(tx: DbTransaction, userId: string, balances: BalanceSnapshot[], since: Date): Promise<void> {
  for (const balance of balances) {
    const interest = await accruedInterestSince(tx, userId, balance.accountId, since);
    const ownBalance = toFixed(add(dec(balance.ownBalance), interest), 4);
    const restored = await tx
      .update(accounts)
      .set({ ownBalance, currentDebt: balance.currentDebt, updatedAt: new Date() })
      .where(eq(accounts.id, balance.accountId))
      .returning({ id: accounts.id });
    if (restored.length === 0) throw new ApiError(409, "Una cuenta del movimiento ya no existe");
  }
}

// Un rendimiento posterior en la cuenta impide revertir una edición: restaurar su fecha de acumulado
// haría que el job volviera a acumular días que ya tienen bitácora. Revierte primero los más recientes.
async function assertNoLaterAccruals(tx: DbTransaction, userId: string, accountIds: string[], since: Date): Promise<void> {
  if (accountIds.length === 0) return;
  const [later] = await tx
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.userId, userId),
        eq(auditLogs.toolName, ACCRUAL_TOOL),
        inArray(auditLogs.entityId, accountIds),
        gt(auditLogs.createdAt, since),
        isNull(auditLogs.revertedAt),
      ),
    )
    .limit(1);
  if (later) {
    throw new ApiError(409, "Hay rendimientos posteriores en esta cuenta. Revierte primero los más recientes.");
  }
}

// Revierte el rendimiento de una cuenta: vuelve al saldo y la fecha de antes, y al estado del CDT.
// Solo procede si la cuenta sigue exactamente como la dejó el job. Si hubo cambios después, falla.
async function revertAccrual(tx: DbTransaction, userId: string, entry: AuditRow): Promise<void> {
  const accountId = requireEntityId(entry);
  const before = entry.beforeJson as AccrualSnapshot | null;
  const after = entry.afterJson as AccrualSnapshot | null;
  if (!before || !after) throw new ApiError(409, "La entrada de bitácora no tiene el estado del rendimiento");

  const [account] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.userId, userId)))
    .for("update");
  if (!account) throw new ApiError(409, "La cuenta ya no existe");

  const [cdt] = await tx.select().from(cdts).where(eq(cdts.accountId, accountId)).limit(1);
  const current: AccrualSnapshot = {
    ownBalance: account.ownBalance,
    lastAccruedOn: account.lastAccruedOn,
    cdtStatus: cdt?.status ?? null,
  };
  if (!sameAccrualState(current, after)) {
    throw new ApiError(409, "La cuenta cambió después de este rendimiento. Revierte primero los cambios más recientes.");
  }

  await tx
    .update(accounts)
    .set({ ownBalance: before.ownBalance, lastAccruedOn: before.lastAccruedOn, updatedAt: new Date() })
    .where(eq(accounts.id, accountId));
  if (cdt && before.cdtStatus !== null) {
    await tx.update(cdts).set({ status: before.cdtStatus }).where(eq(cdts.accountId, accountId));
  }
}

async function transactionExists(tx: DbTransaction, id: string): Promise<void> {
  const [row] = await tx.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, id)).limit(1);
  if (!row) throw new ApiError(409, "El movimiento ya no existe");
}

// Aplica la inversa de una entrada de bitácora. Corre dentro de la misma transacción que la reversión.
async function applyRevert(tx: DbTransaction, userId: string, entry: AuditRow): Promise<void> {
  const toolName = entry.toolName ?? "";
  // La bitácora guarda estos valores como JSON que escribe este módulo. Se leen con su forma esperada.
  const before = entry.beforeJson;

  if (toolName === ACCRUAL_TOOL) {
    await revertAccrual(tx, userId, entry);
    return;
  }
  if (ACCOUNT_CREATION.has(toolName) && before === null) {
    await deleteCreatedAccount(tx, requireEntityId(entry));
    return;
  }
  if (ACCOUNT_UPDATE.has(toolName) && before !== null) {
    const accountId = requireEntityId(entry);
    await assertNoLaterAccruals(tx, userId, [accountId], entry.createdAt);
    await restoreAccountSnapshot(tx, userId, accountId, before as AccountSnapshot);
    return;
  }

  switch (toolName) {
    case "transactions.create": {
      const { accounts: balances } = before as TransactionCreateBefore;
      const id = requireEntityId(entry);
      await transactionExists(tx, id);
      await tx.delete(transactions).where(eq(transactions.id, id));
      await restoreBalances(tx, userId, balances, entry.createdAt);
      return;
    }
    case "transactions.update": {
      const { transaction, accounts: balances } = before as TransactionUpdateBefore;
      const id = requireEntityId(entry);
      await transactionExists(tx, id);
      await tx
        .update(transactions)
        .set({
          ...transaction,
          occurredAt: new Date(transaction.occurredAt),
        })
        .where(eq(transactions.id, id));
      await restoreBalances(tx, userId, balances, entry.createdAt);
      return;
    }
    case "accounts.reorder": {
      // El orden anterior vuelve solo si el nivel sigue como quedó al reordenar (ver restoreAccountOrder).
      const after = (entry.afterJson as { result?: ReorderResult } | null)?.result;
      if (!after) throw new ApiError(409, "La entrada de bitácora no tiene el orden guardado");
      await restoreAccountOrder(tx, userId, before as ReorderSnapshot, after);
      return;
    }
    case "settings.update": {
      const previous = before as UserSettings;
      await tx
        .update(userSettings)
        .set({ ...previous, updatedAt: new Date() })
        .where(eq(userSettings.userId, userId));
      return;
    }
    default:
      throw new ApiError(409, "Esta operación no admite reversión");
  }
}

// Revierte una entrada de la bitácora de forma atómica: restaura el estado previo y marca
// la entrada como revertida. La reversión queda registrada como "audit.revert".
export function revertAuditEntry(
  tx: DbTransaction,
  userId: string,
  auditId: string,
  idempotencyKey: string,
  actor?: AuditActor,
) {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "audit.revert", entityType: "audit_log", idempotencyKey },
    async () => {
      const [entry] = await tx.select().from(auditLogs).where(eq(auditLogs.id, auditId)).limit(1);
      if (!entry) throw new ApiError(404, "Entrada de bitácora no encontrada");
      if (entry.revertedAt) throw new ApiError(409, "Esa entrada ya fue revertida");

      await applyRevert(tx, userId, entry);

      // Un rendimiento revertido libera su clave: el job puede volver a acumular ese día.
      await tx
        .update(auditLogs)
        .set({
          revertedAt: new Date(),
          ...(entry.toolName === ACCRUAL_TOOL ? { idempotencyKey: null } : {}),
        })
        .where(eq(auditLogs.id, auditId));

      return {
        result: { revertedAuditId: auditId, revertedToolName: entry.toolName },
        entityId: auditId,
        before: null,
      };
    },
  );
}

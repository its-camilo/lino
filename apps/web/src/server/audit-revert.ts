import { eq, or } from "drizzle-orm";
import type { UserSettings } from "@lino/contracts";
import { accounts, auditLogs, type DbTransaction, transactions, userSettings } from "@lino/db";
import { type AuditActor, idempotentWrite } from "./audit";
import { type AccountSnapshot, restoreAccountSnapshot } from "./accounts";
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

// Devuelve los saldos de cada cuenta del movimiento a su valor previo.
async function restoreBalances(tx: DbTransaction, balances: BalanceSnapshot[]): Promise<void> {
  for (const balance of balances) {
    const restored = await tx
      .update(accounts)
      .set({ ownBalance: balance.ownBalance, currentDebt: balance.currentDebt, updatedAt: new Date() })
      .where(eq(accounts.id, balance.accountId))
      .returning({ id: accounts.id });
    if (restored.length === 0) throw new ApiError(409, "Una cuenta del movimiento ya no existe");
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

  if (ACCOUNT_CREATION.has(toolName) && before === null) {
    await deleteCreatedAccount(tx, requireEntityId(entry));
    return;
  }
  if (ACCOUNT_UPDATE.has(toolName) && before !== null) {
    await restoreAccountSnapshot(tx, userId, requireEntityId(entry), before as AccountSnapshot);
    return;
  }

  switch (toolName) {
    case "transactions.create": {
      const { accounts: balances } = before as TransactionCreateBefore;
      const id = requireEntityId(entry);
      await transactionExists(tx, id);
      await tx.delete(transactions).where(eq(transactions.id, id));
      await restoreBalances(tx, balances);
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
      await restoreBalances(tx, balances);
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

      await tx.update(auditLogs).set({ revertedAt: new Date() }).where(eq(auditLogs.id, auditId));

      return {
        result: { revertedAuditId: auditId, revertedToolName: entry.toolName },
        entityId: auditId,
        before: null,
      };
    },
  );
}

import { and, desc, eq, gte, lte, lt } from "drizzle-orm";
import { CurrencyCodeSchema, type DailySnapshot, type SnapshotsQuery } from "@lino/contracts";
import { add, convertAmount, dec, type Dec, MONEY_SCALE, resolveFxRate, sub, toFixed } from "@lino/core";
import {
  dailyAccountSnapshots,
  dailySnapshots,
  type Db,
  type DbTransaction,
  transactions,
  userSettings,
  users,
  withUserContext,
} from "@lino/db";
import type { AccountTreeNodeDto } from "@/lib/dto";
import { buildAccountsResponse, listActiveAccounts } from "./accounts";
import { loadFxRates } from "./fx";

const MS_PER_DAY = 86_400_000;

interface AccountFlow {
  external: Dec;
  internal: Dec;
}

// Movimientos del día civil de Bogotá (medianoche local = 05:00 UTC).
async function loadDayTransactions(tx: DbTransaction, today: string) {
  const start = Date.parse(`${today}T00:00:00-05:00`);
  return tx
    .select()
    .from(transactions)
    .where(and(gte(transactions.occurredAt, new Date(start)), lt(transactions.occurredAt, new Date(start + MS_PER_DAY))));
}

// Guarda el total del día y una fila por cuenta. Es idempotente: volver a correrlo reemplaza el día.
// Flujo externo: ingresos y gastos que cruzan la frontera de Lino. Los rendimientos no cuentan.
// Flujo interno: transferencias entre cuentas propias.
export async function snapshotUser(db: Db, userId: string, today: string): Promise<void> {
  await withUserContext(db, userId, async (tx) => {
    const [settings] = await tx
      .select({ nativeCurrency: userSettings.nativeCurrency })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    const nativeCurrency = CurrencyCodeSchema.parse(settings?.nativeCurrency ?? "COP");

    const rates = await loadFxRates(tx, today);
    const response = buildAccountsResponse(await listActiveAccounts(tx, userId), rates, nativeCurrency);

    const subtreeById = new Map<string, string>();
    const walk = (nodes: AccountTreeNodeDto[]) => {
      for (const node of nodes) {
        subtreeById.set(node.id, node.subtreeBalanceNative);
        walk(node.children);
      }
    };
    walk(response.roots);

    let netExternal: Dec = dec("0");
    const flows = new Map<string, AccountFlow>();
    const flowOf = (id: string): AccountFlow => {
      const existing = flows.get(id);
      if (existing) return existing;
      const created: AccountFlow = { external: dec("0"), internal: dec("0") };
      flows.set(id, created);
      return created;
    };

    for (const txn of await loadDayTransactions(tx, today)) {
      const amount = dec(txn.amount);
      const nativeAmount = dec(
        convertAmount(txn.amount, CurrencyCodeSchema.parse(txn.currency), nativeCurrency, rates),
      );

      if (txn.type === "income" && txn.toAccountId) {
        netExternal = add(netExternal, nativeAmount);
        const flow = flowOf(txn.toAccountId);
        flow.external = add(flow.external, amount);
      } else if ((txn.type === "expense" || txn.type === "fee") && txn.fromAccountId) {
        netExternal = sub(netExternal, nativeAmount);
        const flow = flowOf(txn.fromAccountId);
        flow.external = sub(flow.external, amount);
      } else if (txn.type === "transfer") {
        if (txn.fromAccountId) {
          const flow = flowOf(txn.fromAccountId);
          flow.internal = sub(flow.internal, amount);
        }
        if (txn.toAccountId) {
          const flow = flowOf(txn.toAccountId);
          flow.internal = add(flow.internal, amount);
        }
      }
    }

    const { summary } = response;
    const totals = {
      userId,
      date: today,
      nativeCurrency,
      grossBalance: summary.grossBalance,
      totalDebt: summary.totalDebt,
      netWorth: summary.netWorth,
      availableCredit: summary.availableCredit,
      buyingPower: summary.buyingPower,
      netExternalFlow: toFixed(netExternal, MONEY_SCALE),
    };
    await tx
      .insert(dailySnapshots)
      .values(totals)
      .onConflictDoUpdate({ target: [dailySnapshots.userId, dailySnapshots.date], set: totals });

    for (const account of response.accounts) {
      const subtree = subtreeById.get(account.id);
      if (subtree === undefined) throw new Error(`Falta el subárbol de la cuenta ${account.id}`);

      const flow = flows.get(account.id) ?? { external: dec("0"), internal: dec("0") };
      const ownLocal = account.isLiability
        ? toFixed(sub(dec("0"), dec(account.currentDebt ?? "0")), MONEY_SCALE)
        : account.ownBalance;

      const row = {
        userId,
        accountId: account.id,
        date: today,
        ownBalanceLocal: ownLocal,
        subtreeBalanceNative: subtree,
        currency: account.currency,
        fxRate: toFixed(dec(resolveFxRate(account.currency, nativeCurrency, rates)), 6),
        externalFlowLocal: toFixed(flow.external, MONEY_SCALE),
        internalFlowLocal: toFixed(flow.internal, MONEY_SCALE),
      };
      await tx
        .insert(dailyAccountSnapshots)
        .values(row)
        .onConflictDoUpdate({
          target: [dailyAccountSnapshots.userId, dailyAccountSnapshots.accountId, dailyAccountSnapshots.date],
          set: row,
        });
    }
  });
}

export async function listUserIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users);
  return rows.map((row) => row.id);
}

// Snapshots guardados del usuario, del más reciente al más antiguo. Sin filtro de fechas, los últimos `limit` días.
export async function listDailySnapshots(tx: DbTransaction, query: SnapshotsQuery): Promise<DailySnapshot[]> {
  const rows = await tx
    .select({
      date: dailySnapshots.date,
      grossBalance: dailySnapshots.grossBalance,
      totalDebt: dailySnapshots.totalDebt,
      netWorth: dailySnapshots.netWorth,
      availableCredit: dailySnapshots.availableCredit,
      buyingPower: dailySnapshots.buyingPower,
      netExternalFlow: dailySnapshots.netExternalFlow,
    })
    .from(dailySnapshots)
    .where(
      and(
        query.from ? gte(dailySnapshots.date, query.from) : undefined,
        query.to ? lte(dailySnapshots.date, query.to) : undefined,
      ),
    )
    .orderBy(desc(dailySnapshots.date))
    .limit(query.limit);
  return rows;
}

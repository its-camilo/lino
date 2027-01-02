import { and, desc, eq, gte, isNull, lte, lt } from "drizzle-orm";
import { type CurrencyCode, CurrencyCodeSchema, type DailySnapshot, type SnapshotsQuery } from "@lino/contracts";
import {
  add,
  addDays,
  convertAmount,
  dec,
  type Dec,
  FxRateNotFoundError,
  type FxRateLookup,
  MONEY_SCALE,
  mul,
  resolveFxRate,
  round,
  sub,
  toFixed,
} from "@lino/core";
import {
  accountHoldings,
  accounts,
  dailyAccountSnapshots,
  dailyHoldingSnapshots,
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

export interface AccountFlow {
  external: Dec;
  internal: Dec;
}

export interface DayFlows {
  // Flujo externo neto del día en moneda nativa (ingresos menos gastos).
  netExternal: Dec;
  // Flujos por cuenta en moneda de la cuenta.
  byAccount: Map<string, AccountFlow>;
}

type TransactionRow = typeof transactions.$inferSelect;

// Movimientos de los días civiles de Bogotá de [startDay, endDayExclusive). Medianoche local = 05:00 UTC.
// El filtro por user_id es explícito: RLS no aísla si la conexión tiene BYPASSRLS.
export async function loadTransactionsInRange(
  tx: DbTransaction,
  userId: string,
  startDay: string,
  endDayExclusive: string,
): Promise<TransactionRow[]> {
  return tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        gte(transactions.occurredAt, new Date(Date.parse(`${startDay}T00:00:00-05:00`))),
        lt(transactions.occurredAt, new Date(Date.parse(`${endDayExclusive}T00:00:00-05:00`))),
      ),
    );
}

async function loadDayTransactions(tx: DbTransaction, userId: string, day: string): Promise<TransactionRow[]> {
  return loadTransactionsInRange(tx, userId, day, addDays(day, 1));
}

export function emptyDayFlows(): DayFlows {
  return { netExternal: dec("0"), byAccount: new Map() };
}

// Reglas de flujo, compartidas por el snapshot nocturno, el análisis de hoy y los días que faltaron.
// Flujo externo: ingresos y gastos que cruzan la frontera de Lino. Los rendimientos no cuentan.
// Flujo interno: transferencias entre cuentas propias (cada lado suma a su cuenta).
// Suma los movimientos dados a `flows`. Los montos por cuenta quedan en su moneda; el neto, en la nativa.
export function addTransactionFlows(
  flows: DayFlows,
  txns: readonly TransactionRow[],
  rates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
): void {
  const flowOf = (id: string): AccountFlow => {
    const existing = flows.byAccount.get(id);
    if (existing) return existing;
    const created: AccountFlow = { external: dec("0"), internal: dec("0") };
    flows.byAccount.set(id, created);
    return created;
  };

  for (const txn of txns) {
    const amount = dec(txn.amount);
    const nativeAmount = dec(convertAmount(txn.amount, CurrencyCodeSchema.parse(txn.currency), nativeCurrency, rates));

    if (txn.type === "income" && txn.toAccountId) {
      flows.netExternal = add(flows.netExternal, nativeAmount);
      const flow = flowOf(txn.toAccountId);
      flow.external = add(flow.external, amount);
    } else if ((txn.type === "expense" || txn.type === "fee") && txn.fromAccountId) {
      flows.netExternal = sub(flows.netExternal, nativeAmount);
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
}

// Flujos del día de Bogotá para el snapshot y para el análisis de hoy.
export async function loadDayFlows(
  tx: DbTransaction,
  userId: string,
  day: string,
  rates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
): Promise<DayFlows> {
  const flows = emptyDayFlows();
  addTransactionFlows(flows, await loadDayTransactions(tx, userId, day), rates, nativeCurrency);
  return flows;
}

// Valor de un holding en la moneda de la cuenta. Usa valueUsd y, si no hay, valueNative.
// Null si no hay tasa: la foto queda sin valor para ese activo.
export function holdingValueLocal(
  valueUsd: string | null,
  valueNative: string | null,
  nativeCurrency: CurrencyCode,
  accountCurrency: CurrencyCode,
  rates: readonly FxRateLookup[],
): string | null {
  const source: { amount: string; from: CurrencyCode } | null =
    valueUsd !== null
      ? { amount: valueUsd, from: "USD" }
      : valueNative !== null
        ? { amount: valueNative, from: nativeCurrency }
        : null;
  if (source === null) return null;

  try {
    const rate = resolveFxRate(source.from, accountCurrency, rates);
    return toFixed(round(mul(dec(source.amount), dec(rate)), MONEY_SCALE), MONEY_SCALE);
  } catch (error) {
    if (error instanceof FxRateNotFoundError) return null;
    throw error;
  }
}

export interface HoldingValue {
  accountId: string;
  assetSymbol: string;
  quantity: string;
  // Valor en la moneda de la cuenta. Null si no se pudo convertir.
  valueLocal: string | null;
  currency: CurrencyCode;
  source: string;
}

// Holdings de las cuentas activas, con su valor en la moneda de cada cuenta.
export async function listCurrentHoldings(
  tx: DbTransaction,
  userId: string,
  rates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
): Promise<HoldingValue[]> {
  const rows = await tx
    .select({ holding: accountHoldings, currency: accounts.currency })
    .from(accountHoldings)
    .innerJoin(accounts, eq(accountHoldings.accountId, accounts.id))
    .where(and(eq(accountHoldings.userId, userId), isNull(accounts.archivedAt)));

  return rows.map(({ holding, currency }) => {
    const accountCurrency = CurrencyCodeSchema.parse(currency);
    return {
      accountId: holding.accountId,
      assetSymbol: holding.assetSymbol,
      quantity: holding.quantity,
      valueLocal: holdingValueLocal(holding.valueUsd, holding.valueNative, nativeCurrency, accountCurrency, rates),
      currency: accountCurrency,
      source: holding.source,
    };
  });
}

// Guarda el total del día, una fila por cuenta y la foto de holdings. Es idempotente: volver a correrlo reemplaza el día.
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

    const dayFlows = await loadDayFlows(tx, userId, today, rates, nativeCurrency);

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
      netExternalFlow: toFixed(dayFlows.netExternal, MONEY_SCALE),
      // Esta foto se toma aunque no haya holdings: así un inicio vacío se distingue de un día sin foto.
      holdingsSnapshotted: true,
    };
    await tx
      .insert(dailySnapshots)
      .values(totals)
      .onConflictDoUpdate({ target: [dailySnapshots.userId, dailySnapshots.date], set: totals });

    for (const account of response.accounts) {
      const subtree = subtreeById.get(account.id);
      if (subtree === undefined) throw new Error(`Falta el subárbol de la cuenta ${account.id}`);

      const flow = dayFlows.byAccount.get(account.id) ?? { external: dec("0"), internal: dec("0") };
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

    // Foto de holdings del día: se borra la del día y se escribe la actual. Sin holdings, no queda fila.
    await tx
      .delete(dailyHoldingSnapshots)
      .where(and(eq(dailyHoldingSnapshots.userId, userId), eq(dailyHoldingSnapshots.date, today)));
    const holdings = await listCurrentHoldings(tx, userId, rates, nativeCurrency);
    if (holdings.length > 0) {
      await tx.insert(dailyHoldingSnapshots).values(
        holdings.map((holding) => ({
          userId,
          accountId: holding.accountId,
          date: today,
          assetSymbol: holding.assetSymbol,
          quantity: holding.quantity,
          valueLocal: holding.valueLocal,
          currency: holding.currency,
          source: holding.source,
        })),
      );
    }
  });
}

export async function listUserIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users);
  return rows.map((row) => row.id);
}

// Snapshots guardados del usuario, del más reciente al más antiguo. Sin filtro de fechas, los últimos `limit` días.
export async function listDailySnapshots(
  tx: DbTransaction,
  userId: string,
  query: SnapshotsQuery,
): Promise<DailySnapshot[]> {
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
        eq(dailySnapshots.userId, userId),
        query.from ? gte(dailySnapshots.date, query.from) : undefined,
        query.to ? lte(dailySnapshots.date, query.to) : undefined,
      ),
    )
    .orderBy(desc(dailySnapshots.date))
    .limit(query.limit);
  return rows;
}

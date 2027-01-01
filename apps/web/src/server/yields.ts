import { and, eq, gte, inArray, lte } from "drizzle-orm";
import type { CurrencyCode } from "@lino/contracts";
import {
  add,
  computeYieldForecast,
  dec,
  type Dec,
  type FxRateLookup,
  type ForecastResult,
  MONEY_SCALE,
  mul,
  round,
  sub,
  toFixed,
  type YieldPosition,
} from "@lino/core";
import { dailyAccountSnapshots, type DbTransaction } from "@lino/db";
import type { ActiveAccounts } from "./accounts";
import { sumDecimals, type YieldAccount, yieldAccountsOf } from "./accrual";

// Cuentas con rendimiento (cajitas y CDT) del usuario y su historia, para separar el resto del patrimonio.
export interface YieldDay {
  // Saldo de las cuentas con rendimiento ese día, en moneda nativa.
  balance: Dec;
  // Flujo externo más interno de esas cuentas ese día, en moneda nativa. Las transferencias entre dos cuentas
  // con rendimiento se cancelan; las que cruzan hacia el resto tienen el signo opuesto en el resto.
  flow: Dec;
}

export interface YieldContext {
  accounts: YieldAccount[];
  byDate: Map<string, YieldDay>;
  // Saldo de hoy de las cuentas con rendimiento, en moneda nativa.
  balanceNow: Dec;
}

const ZERO_DAY: YieldDay = { balance: dec("0"), flow: dec("0") };

// Carga las cuentas con rendimiento de hoy y su saldo y flujo de cada día entre `from` y `to`.
// El saldo histórico sale de daily_account_snapshots: saldo local × tasa guardada ese día.
export async function loadYieldContext(
  tx: DbTransaction,
  userId: string,
  active: ActiveAccounts,
  rates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
  from: string,
  to: string,
): Promise<YieldContext> {
  const accounts = yieldAccountsOf(active.rows, active.cdtById, rates, nativeCurrency);
  const byDate = new Map<string, YieldDay>();
  const ids = accounts.map((account) => account.id);

  if (ids.length > 0 && from <= to) {
    const rows = await tx
      .select()
      .from(dailyAccountSnapshots)
      .where(
        and(
          eq(dailyAccountSnapshots.userId, userId),
          inArray(dailyAccountSnapshots.accountId, ids),
          gte(dailyAccountSnapshots.date, from),
          lte(dailyAccountSnapshots.date, to),
        ),
      );
    for (const row of rows) {
      const fx = dec(row.fxRate);
      const day = byDate.get(row.date) ?? ZERO_DAY;
      const flowLocal = add(dec(row.externalFlowLocal), dec(row.internalFlowLocal));
      byDate.set(row.date, {
        balance: add(day.balance, round(mul(dec(row.ownBalanceLocal), fx), MONEY_SCALE)),
        flow: add(day.flow, round(mul(flowLocal, fx), MONEY_SCALE)),
      });
    }
  }

  return { accounts, byDate, balanceNow: sumDecimals(accounts.map((account) => account.balance)) };
}

// Patrimonio de un día sin las cuentas con rendimiento de hoy. Sin historia de esas cuentas, queda igual.
export function restOfDay(context: YieldContext, date: string, netWorth: string): string {
  return toFixed(sub(dec(netWorth), context.byDate.get(date)?.balance ?? ZERO_DAY.balance), MONEY_SCALE);
}

export function yieldPositions(context: YieldContext): YieldPosition[] {
  return context.accounts.map((account) => ({
    balance: account.balance,
    annualRateEa: account.annualRateEa,
    ...(account.startDate !== undefined ? { startDate: account.startDate } : {}),
    ...(account.maturityDate !== undefined ? { maturityDate: account.maturityDate } : {}),
  }));
}

// Previsión a 30 días para Inicio y Análisis. `history` son los días anteriores a hoy, sin hoy.
export function forecastWithYields(
  context: YieldContext,
  history: readonly { date: string; netWorth: string }[],
  netWorthNow: string,
  today: string,
): ForecastResult | null {
  const rest = [
    ...history.map((point) => ({ date: point.date, netWorth: restOfDay(context, point.date, point.netWorth) })),
    { date: today, netWorth: toFixed(sub(dec(netWorthNow), context.balanceNow), MONEY_SCALE) },
  ];
  return computeYieldForecast(rest, netWorthNow, yieldPositions(context), today);
}

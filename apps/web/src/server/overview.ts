import { and, asc, eq, gte, lt, lte } from "drizzle-orm";
import type { NativeCurrency, OverviewQuery } from "@lino/contracts";
import {
  bogotaDate,
  computeVariation,
  type PeriodRange,
  resolvePeriodRange,
} from "@lino/core";
import { dailySnapshots, type DbTransaction } from "@lino/db";
import type { OverviewPoint, OverviewResponse } from "@/lib/dto";
import { buildAccountsResponse, listActiveAccounts } from "./accounts";
import { latestUsdCopRate, loadFxRates } from "./fx";
import { forecastWithYields, loadYieldContext } from "./yields";

const FORECAST_LOOKBACK_DAYS = 30;

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

// Serie del periodo: snapshots nocturnos más el punto de hoy calculado al momento.
// Hoy no tiene snapshot hasta las 23:00, así que el gráfico siempre muestra el saldo actual.
export async function buildOverview(
  tx: DbTransaction,
  userId: string,
  query: OverviewQuery,
  nativeCurrency: NativeCurrency,
  nowIso: string,
): Promise<OverviewResponse> {
  const today = bogotaDate(nowIso);
  const custom: PeriodRange | undefined =
    query.from && query.to ? { start: query.from, end: query.to } : undefined;
  const range = resolvePeriodRange(query.period, nowIso, custom);

  const rates = await loadFxRates(tx, today);
  const active = await listActiveAccounts(tx, userId);
  const live = buildAccountsResponse(active, rates, nativeCurrency);

  const stored = await tx
    .select({
      date: dailySnapshots.date,
      grossBalance: dailySnapshots.grossBalance,
      netWorth: dailySnapshots.netWorth,
      buyingPower: dailySnapshots.buyingPower,
    })
    .from(dailySnapshots)
    .where(
      and(
        eq(dailySnapshots.userId, userId),
        gte(dailySnapshots.date, range.start),
        lte(dailySnapshots.date, range.end),
      ),
    )
    .orderBy(asc(dailySnapshots.date));

  const series: OverviewPoint[] = stored
    .filter((point) => point.date !== today)
    .map((point) => ({
      date: point.date,
      grossBalance: point.grossBalance,
      netWorth: point.netWorth,
      buyingPower: point.buyingPower,
    }));

  if (range.start <= today && today <= range.end) {
    series.push({
      date: today,
      grossBalance: live.summary.grossBalance,
      netWorth: live.summary.netWorth,
      buyingPower: live.summary.buyingPower,
    });
  }

  const forecastRows = await tx
    .select({ date: dailySnapshots.date, netWorth: dailySnapshots.netWorth })
    .from(dailySnapshots)
    .where(
      and(
        eq(dailySnapshots.userId, userId),
        gte(dailySnapshots.date, shiftDate(today, -FORECAST_LOOKBACK_DAYS)),
        lt(dailySnapshots.date, today),
      ),
    );
  const yields = await loadYieldContext(
    tx,
    userId,
    active,
    rates,
    nativeCurrency,
    shiftDate(today, -FORECAST_LOOKBACK_DAYS),
    shiftDate(today, -1),
  );

  return {
    period: { key: query.period, start: range.start, end: range.end },
    nativeCurrency,
    current: live.summary,
    series,
    variation: computeVariation(series.map((p) => ({ date: p.date, netWorth: p.netWorth }))),
    forecast: forecastWithYields(yields, forecastRows, live.summary.netWorth, today),
    trm: await latestUsdCopRate(tx, today),
  };
}

import { and, asc, desc, eq, gt, gte, lt, lte } from "drizzle-orm";
import {
  type AnalysisResponse,
  type AttributionAsset,
  type AttributionComponent,
  type AttributionNodeDto,
  CurrencyCodeSchema,
  type NativeCurrency,
  type OverviewQuery,
} from "@lino/contracts";
import {
  type AssetPositionInput,
  type AttributionNodeInput,
  type AttributionRow,
  add,
  attributeNodes,
  bogotaDate,
  computePerformance,
  convertAmount,
  type Dec,
  dec,
  FxRateNotFoundError,
  type FxRateLookup,
  MONEY_SCALE,
  pointsOf,
  type PeriodRange,
  type PerformanceMetrics,
  type PerformancePoint,
  projectYieldBalance,
  resolveFxRate,
  resolvePeriodRange,
  splitNodeAssets,
  sub,
  toFixed,
} from "@lino/core";
import {
  accounts,
  dailyAccountSnapshots,
  dailyHoldingSnapshots,
  dailySnapshots,
  type DbTransaction,
} from "@lino/db";
import type { AccountTreeNodeDto } from "@/lib/dto";
import { ACCOUNT_ORDER, buildAccountsResponse, listActiveAccounts } from "./accounts";
import { buildVariationText, groupComponents } from "./analysis-text";
import { sumDecimals } from "./accrual";
import { loadFxRates } from "./fx";
import { buildRiskSection, emptyRiskSection, type LiveDay, listRiskAccounts } from "./risk";
import { resolveRiskFree } from "./risk-free";
import { type DayFlows, emptyDayFlows, listCurrentHoldings, loadDayFlows } from "./snapshots";
import { forecastWithYields, loadYieldContext, type YieldContext } from "./yields";

const MS_PER_DAY = 86_400_000;
const FORECAST_LOOKBACK_DAYS = 30;
const PROJECTION_DAYS = 365;
const NO_HISTORY_MESSAGE = "Lino guarda el saldo cada noche a las 23:00; vuelve mañana para ver la variación.";
const NO_ACCOUNTS_MESSAGE = "Agrega una cuenta para ver cómo cambia tu saldo.";
const NO_BREAKDOWN_AT_START = "Sin foto de holdings al inicio, así que no hay desglose por activo.";
const NO_BREAKDOWN_AT_END = "Sin foto de holdings al final, así que no hay desglose por activo.";
const NO_BREAKDOWN_VALUE = "Algún activo no tiene valor convertido, así que no hay desglose por activo.";

interface HoldingPoint {
  accountId: string;
  assetSymbol: string;
  quantity: string;
  valueLocal: string | null;
}

// Valor propio y tasa de un nodo en una fecha (o en vivo).
interface NodeSide {
  value: string;
  fx: string;
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

// Tasa del nodo en una fecha. Si no hay tasa y hay un respaldo (la otra fecha), usa el respaldo.
function rateFor(currency: string, nativeCurrency: string, rates: readonly FxRateLookup[], fallback?: string): string {
  try {
    return resolveFxRate(CurrencyCodeSchema.parse(currency), CurrencyCodeSchema.parse(nativeCurrency), rates);
  } catch (error) {
    if (fallback !== undefined && error instanceof FxRateNotFoundError) return fallback;
    throw error;
  }
}

// Último día del usuario con snapshot en o antes de `date`.
async function lastSnapshotOnOrBefore(tx: DbTransaction, userId: string, date: string): Promise<string | null> {
  const [row] = await tx
    .select({ date: dailySnapshots.date })
    .from(dailySnapshots)
    .where(and(eq(dailySnapshots.userId, userId), lte(dailySnapshots.date, date)))
    .orderBy(desc(dailySnapshots.date))
    .limit(1);
  return row?.date ?? null;
}

// Fecha base de la variación: el último snapshot anterior al inicio del periodo (el día anterior si existe).
// Solo si no hay ninguno anterior, el primero dentro del periodo.
async function findBaseDate(tx: DbTransaction, userId: string, start: string, endDate: string): Promise<string | null> {
  const [before] = await tx
    .select({ date: dailySnapshots.date })
    .from(dailySnapshots)
    .where(and(eq(dailySnapshots.userId, userId), lt(dailySnapshots.date, start)))
    .orderBy(desc(dailySnapshots.date))
    .limit(1);
  if (before) return before.date;

  const [first] = await tx
    .select({ date: dailySnapshots.date })
    .from(dailySnapshots)
    .where(
      and(
        eq(dailySnapshots.userId, userId),
        gte(dailySnapshots.date, start),
        lt(dailySnapshots.date, endDate),
      ),
    )
    .orderBy(asc(dailySnapshots.date))
    .limit(1);
  return first?.date ?? null;
}

// Flujos externos e internos de un nodo sumados en el periodo, en moneda de la cuenta.
interface FlowSum {
  external: Dec;
  internal: Dec;
}

function addFlow(flows: Map<string, FlowSum>, accountId: string, external: Dec, internal: Dec): void {
  const current = flows.get(accountId) ?? { external: dec("0"), internal: dec("0") };
  flows.set(accountId, { external: add(current.external, external), internal: add(current.internal, internal) });
}

function flattenRows(rows: readonly AttributionRow[]): AttributionRow[] {
  return rows.flatMap((row) => [row, ...flattenRows(row.children)]);
}

function toNodeDto(row: AttributionRow, extras: ReadonlyMap<string, { assets: AttributionAsset[] | null; note: string | null }>): AttributionNodeDto {
  const extra = extras.get(row.id);
  return {
    id: row.id,
    name: row.name,
    performance: row.performance,
    transfers: row.transfers,
    amount: row.amount,
    subtreeAmount: row.subtreeAmount,
    points: row.points,
    assets: extra?.assets ?? null,
    assetsNote: extra?.note ?? null,
    children: row.children.map((child) => toNodeDto(child, extras)),
  };
}

// Posiciones de un nodo: cada activo con su cantidad y valor al inicio y al final.
function positionsOf(base: readonly HoldingPoint[], end: readonly HoldingPoint[]): AssetPositionInput[] {
  const symbols = [...new Set([...base, ...end].map((holding) => holding.assetSymbol))];
  return symbols.map((symbol) => {
    const start = base.find((holding) => holding.assetSymbol === symbol);
    const finish = end.find((holding) => holding.assetSymbol === symbol);
    return {
      symbol,
      quantity0: start?.quantity ?? "0",
      value0: start?.valueLocal ?? "0",
      quantityT: finish?.quantity ?? "0",
      valueT: finish?.valueLocal ?? "0",
    };
  });
}

// Respuesta sin atribución: la serie y la previsión sí se muestran, como en Inicio.
function unavailable(
  base: BaseResponse,
  status: "sin_cuentas" | "historial_insuficiente",
  message: string,
): AnalysisResponse {
  return {
    ...base,
    status,
    message,
    startValue: null,
    endValue: null,
    change: null,
    changePct: null,
    text: null,
    components: [],
    attribution: null,
    metrics: null,
  };
}

type BaseResponse = Pick<AnalysisResponse, "period" | "nativeCurrency" | "series" | "forecast" | "risk">;

// Todos los nodos del árbol en una lista plana.
function treeNodes(nodes: readonly AccountTreeNodeDto[]): AccountTreeNodeDto[] {
  return nodes.flatMap((node) => [node, ...treeNodes(node.children)]);
}

// Proyección a 1 año con cajitas y CDT. El resto del patrimonio usa su propia tasa (la de su historia) y cada
// cuenta con rendimiento crece con la suya, sin contar dos veces. El flujo del resto descuenta los flujos externos
// e internos de las cuentas con rendimiento: una transferencia hacia una cajita sale del resto, no es un retiro.
// Sin cuentas con rendimiento no cambia nada.
// Las métricas de desempeño (TWR, drawdown, CAGR) siguen siendo del patrimonio total.
function withYieldProjection(
  metrics: PerformanceMetrics | null,
  points: readonly PerformancePoint[],
  yields: YieldContext,
  today: string,
  todayYieldFlow: Dec,
): PerformanceMetrics | null {
  if (!metrics || yields.accounts.length === 0) return metrics;

  // Cada día sin las cuentas con rendimiento. Hoy usa los saldos y flujos en vivo.
  const restPoints: PerformancePoint[] = points.map((point) => {
    const day = point.date === today
      ? { balance: yields.balanceNow, flow: todayYieldFlow }
      : (yields.byDate.get(point.date) ?? { balance: dec("0"), flow: dec("0") });
    return {
      date: point.date,
      netWorth: toFixed(sub(dec(point.netWorth), day.balance), MONEY_SCALE),
      netExternalFlow: toFixed(sub(dec(point.netExternalFlow), day.flow), MONEY_SCALE),
    };
  });
  const rest = computePerformance(restPoints);
  if (!rest) return metrics;

  const yieldEnd = sumDecimals(yields.accounts.map((account) => projectYieldBalance(account, today, PROJECTION_DAYS)));
  return {
    ...metrics,
    projection: {
      basis: rest.projection.basis,
      ratePct: rest.projection.ratePct,
      projectedNetWorth: toFixed(add(dec(rest.projection.projectedNetWorth), yieldEnd), MONEY_SCALE),
      yieldGain: toFixed(sub(yieldEnd, yields.balanceNow), MONEY_SCALE),
    },
  };
}

// Análisis de la variación del periodo. Lee los snapshots guardados y, si el periodo termina hoy,
// los saldos y holdings actuales. Todo el cálculo pasa por attributeNodes y computePerformance.
// Cada consulta filtra por userId además de RLS: la conexión del servidor puede saltarse RLS.
export async function buildAnalysis(
  tx: DbTransaction,
  userId: string,
  query: OverviewQuery,
  nativeCurrency: NativeCurrency,
  nowIso: string,
): Promise<AnalysisResponse> {
  const today = bogotaDate(nowIso);
  const custom: PeriodRange | undefined = query.from && query.to ? { start: query.from, end: query.to } : undefined;
  const range = resolvePeriodRange(query.period, nowIso, custom);
  const live = range.end >= today;
  const currency = CurrencyCodeSchema.parse(nativeCurrency);

  const active = await listActiveAccounts(tx, userId);
  const rates = await loadFxRates(tx, today);
  const liveTree = buildAccountsResponse(active, rates, currency);
  // Sin historial la sección de riesgo sale con datos insuficientes; con historial se llena al final.
  const riskFree = await resolveRiskFree(tx, userId, currency, today);

  // Serie y previsión: las mismas que en Inicio.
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
  const series = stored
    .filter((point) => point.date !== today)
    .map((point) => ({ date: point.date, grossBalance: point.grossBalance, netWorth: point.netWorth, buyingPower: point.buyingPower }));
  if (range.start <= today && today <= range.end) {
    series.push({
      date: today,
      grossBalance: liveTree.summary.grossBalance,
      netWorth: liveTree.summary.netWorth,
      buyingPower: liveTree.summary.buyingPower,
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
  // Previsión: el resto del patrimonio sigue su tendencia y las cuentas con rendimiento crecen con su tasa.
  const forecastYields = await loadYieldContext(
    tx,
    userId,
    active,
    rates,
    currency,
    shiftDate(today, -FORECAST_LOOKBACK_DAYS),
    shiftDate(today, -1),
  );
  const forecast = forecastWithYields(forecastYields, forecastRows, liveTree.summary.netWorth, today);

  const base: BaseResponse = {
    period: { key: query.period, start: range.start, end: range.end, baseDate: null, endDate: null, live },
    nativeCurrency: currency,
    series,
    forecast,
    risk: emptyRiskSection(riskFree.dto),
  };

  if (active.rows.length === 0) return unavailable(base, "sin_cuentas", NO_ACCOUNTS_MESSAGE);

  const endDate = live ? today : await lastSnapshotOnOrBefore(tx, userId, range.end);
  const baseDate = endDate ? await findBaseDate(tx, userId, range.start, endDate) : null;
  if (!endDate || !baseDate || baseDate >= endDate) return unavailable(base, "historial_insuficiente", NO_HISTORY_MESSAGE);

  const withDates: BaseResponse = {
    ...base,
    period: { ...base.period, baseDate, endDate },
  };

  // Totales en los dos extremos. NW_0 sale del snapshot; NW_T, de vivo o del snapshot.
  // La marca de holdings dice si ese día se tomó la foto de holdings, aunque estuviera vacía.
  const [baseTotals] = await tx
    .select({ netWorth: dailySnapshots.netWorth, holdingsSnapshotted: dailySnapshots.holdingsSnapshotted })
    .from(dailySnapshots)
    .where(and(eq(dailySnapshots.userId, userId), eq(dailySnapshots.date, baseDate)))
    .limit(1);
  if (!baseTotals) return unavailable(withDates, "historial_insuficiente", NO_HISTORY_MESSAGE);

  let endNetWorth: string;
  let endKnown = true;
  if (live) {
    endNetWorth = liveTree.summary.netWorth;
  } else {
    const [endTotals] = await tx
      .select({ netWorth: dailySnapshots.netWorth, holdingsSnapshotted: dailySnapshots.holdingsSnapshotted })
      .from(dailySnapshots)
      .where(and(eq(dailySnapshots.userId, userId), eq(dailySnapshots.date, endDate)))
      .limit(1);
    if (!endTotals) return unavailable(withDates, "historial_insuficiente", NO_HISTORY_MESSAGE);
    endNetWorth = endTotals.netWorth;
    endKnown = endTotals.holdingsSnapshotted;
  }

  // Valores propios por nodo en los dos extremos.
  const accountRows = await tx.select().from(accounts).where(eq(accounts.userId, userId)).orderBy(...ACCOUNT_ORDER);
  const meta = new Map(
    accountRows.map((row) => [row.id, { name: row.name, parentId: row.parentId, currency: row.currency }]),
  );

  const baseRows = await tx
    .select()
    .from(dailyAccountSnapshots)
    .where(and(eq(dailyAccountSnapshots.userId, userId), eq(dailyAccountSnapshots.date, baseDate)));
  const baseSides = new Map<string, NodeSide>(
    baseRows.map((row) => [row.accountId, { value: row.ownBalanceLocal, fx: row.fxRate }]),
  );

  const endSides = new Map<string, NodeSide>();
  if (live) {
    for (const row of active.rows) {
      const value = row.isLiability
        ? toFixed(sub(dec("0"), dec(row.currentDebt ?? "0")), MONEY_SCALE)
        : row.ownBalance;
      endSides.set(row.id, { value, fx: resolveFxRate(CurrencyCodeSchema.parse(row.currency), currency, rates) });
    }
  } else {
    const endRows = await tx
      .select()
      .from(dailyAccountSnapshots)
      .where(and(eq(dailyAccountSnapshots.userId, userId), eq(dailyAccountSnapshots.date, endDate)));
    for (const row of endRows) endSides.set(row.accountId, { value: row.ownBalanceLocal, fx: row.fxRate });
  }

  // Flujos del periodo: días posteriores a la base hasta el final. Hoy sale de las transacciones de hoy.
  const flowRows = await tx
    .select()
    .from(dailyAccountSnapshots)
    .where(
      and(
        eq(dailyAccountSnapshots.userId, userId),
        gt(dailyAccountSnapshots.date, baseDate),
        live ? lt(dailyAccountSnapshots.date, today) : lte(dailyAccountSnapshots.date, endDate),
      ),
    );
  const flows = new Map<string, FlowSum>();
  for (const row of flowRows) addFlow(flows, row.accountId, dec(row.externalFlowLocal), dec(row.internalFlowLocal));

  // Cuentas con rendimiento y su historia desde el inicio del periodo, solo si el periodo termina hoy.
  const yields = live ? await loadYieldContext(tx, userId, active, rates, currency, baseDate, shiftDate(today, -1)) : null;

  let todayNetExternal: Dec = dec("0");
  let todayYieldFlow: Dec = dec("0");
  let todayFlows: DayFlows | null = null;
  if (live) {
    const dayFlows = await loadDayFlows(tx, userId, today, rates, currency);
    todayFlows = dayFlows;
    todayNetExternal = dayFlows.netExternal;
    for (const [accountId, flow] of dayFlows.byAccount) {
      addFlow(flows, accountId, flow.external, flow.internal);
      if (yields?.accounts.some((account) => account.id === accountId)) {
        const accountCurrency = CurrencyCodeSchema.parse(meta.get(accountId)?.currency ?? currency);
        const flowLocal = toFixed(add(flow.external, flow.internal), MONEY_SCALE);
        const nativeFlow = convertAmount(flowLocal, accountCurrency, currency, rates);
        todayYieldFlow = add(todayYieldFlow, dec(nativeFlow));
      }
    }
  }

  const ratesAtBase = await loadFxRates(tx, baseDate);

  // Los nodos siguen el orden de las cuentas: el árbol de variación muestra el orden que eligió la persona usuaria.
  const rank = new Map(accountRows.map((row, index) => [row.id, index]));
  const ids = [...new Set<string>([...baseSides.keys(), ...endSides.keys(), ...flows.keys()])].sort(
    (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
  const nodes: AttributionNodeInput[] = [];
  for (const id of ids) {
    const info = meta.get(id);
    if (!info) continue;
    const start = baseSides.get(id);
    const finish = endSides.get(id);
    const fx0 = start?.fx ?? rateFor(info.currency, currency, ratesAtBase, finish?.fx);
    const flow = flows.get(id) ?? { external: dec("0"), internal: dec("0") };
    nodes.push({
      id,
      parentId: info.parentId,
      name: info.name,
      value0: start?.value ?? "0",
      valueT: finish?.value ?? "0",
      fx0,
      fxT: finish?.fx ?? fx0,
      external: toFixed(flow.external, MONEY_SCALE),
      internal: toFixed(flow.internal, MONEY_SCALE),
    });
  }

  const result = attributeNodes(nodes, { startValue: baseTotals.netWorth, endValue: endNetWorth });
  const rowById = new Map(flattenRows(result.rows).map((row) => [row.id, row]));

  // Desglose por activo. Sin foto de holdings al inicio o al final, el nodo queda sin desglose y se dice.
  const baseKnown = baseTotals.holdingsSnapshotted;
  const baseHoldingRows = await tx
    .select()
    .from(dailyHoldingSnapshots)
    .where(and(eq(dailyHoldingSnapshots.userId, userId), eq(dailyHoldingSnapshots.date, baseDate)));
  const baseHoldings: HoldingPoint[] = baseHoldingRows.map((row) => ({
    accountId: row.accountId,
    assetSymbol: row.assetSymbol,
    quantity: row.quantity,
    valueLocal: row.valueLocal,
  }));

  let endHoldings: HoldingPoint[];
  if (live) {
    endHoldings = (await listCurrentHoldings(tx, userId, rates, currency)).map((holding) => ({
      accountId: holding.accountId,
      assetSymbol: holding.assetSymbol,
      quantity: holding.quantity,
      valueLocal: holding.valueLocal,
    }));
  } else {
    const endHoldingRows = await tx
      .select()
      .from(dailyHoldingSnapshots)
      .where(and(eq(dailyHoldingSnapshots.userId, userId), eq(dailyHoldingSnapshots.date, endDate)));
    endHoldings = endHoldingRows.map((row) => ({
      accountId: row.accountId,
      assetSymbol: row.assetSymbol,
      quantity: row.quantity,
      valueLocal: row.valueLocal,
    }));
  }

  const extras = new Map<string, { assets: AttributionAsset[] | null; note: string | null }>();
  for (const node of nodes) {
    const start = baseHoldings.filter((holding) => holding.accountId === node.id);
    const finish = endHoldings.filter((holding) => holding.accountId === node.id);
    if (start.length === 0 && finish.length === 0) continue;

    let note: string | null = null;
    if (!baseKnown) note = NO_BREAKDOWN_AT_START;
    else if (!endKnown) note = NO_BREAKDOWN_AT_END;
    else if ([...start, ...finish].some((holding) => holding.valueLocal === null)) note = NO_BREAKDOWN_VALUE;

    if (note !== null) {
      extras.set(node.id, { assets: null, note });
      continue;
    }
    const row = rowById.get(node.id);
    if (!row) throw new Error(`Falta la fila de atribución ${node.id}`);
    extras.set(node.id, {
      assets: splitNodeAssets(node, row.amount, positionsOf(start, finish)),
      note: null,
    });
  }

  // Cascada y texto: los nodos, el efecto cambiario y los flujos externos, agrupados por tamaño.
  const components: AttributionComponent[] = groupComponents(
    [
      ...flattenRows(result.rows).map((row) => ({ label: row.name, amount: row.amount })),
      { label: "efecto cambiario", amount: result.fxEffect },
      { label: "aportes y retiros netos", amount: result.external },
    ],
    result.residual,
    result.startValue,
  );
  const changePct = pointsOf(dec(result.change), dec(result.startValue));
  const text = buildVariationText({
    period: query.period,
    change: result.change,
    changePct,
    nativeCurrency: currency,
    components,
  });

  // Indicadores de riesgo y métricas: la misma serie del patrimonio total, con los ajustes de flujo.
  const liveDay: LiveDay | null = live
    ? {
        netWorth: endNetWorth,
        netExternal: todayNetExternal,
        nodes: new Map(treeNodes(liveTree.roots).map((node) => [node.id, { own: node.ownBalanceNative, subtree: node.subtreeBalanceNative }])),
        flows: todayFlows ?? emptyDayFlows(),
      }
    : null;
  const risk = await buildRiskSection({
    tx,
    userId,
    baseDate,
    endDate,
    live,
    today,
    nativeCurrency: currency,
    rates,
    liveDay,
    accounts: await listRiskAccounts(tx, userId),
    riskFree,
  });
  const totalMetrics = computePerformance(risk.totalPoints);
  // La proyección usa la serie cruda: el resto del patrimonio no debe ver retiros ni aportes ficticios.
  const metrics = yields ? withYieldProjection(totalMetrics, risk.projectionPoints, yields, today, todayYieldFlow) : totalMetrics;

  return {
    ...withDates,
    risk: risk.section,
    status: "ready",
    message: null,
    startValue: baseTotals.netWorth,
    endValue: endNetWorth,
    change: result.change,
    changePct,
    text,
    components,
    attribution: {
      nodes: result.rows.map((row) => toNodeDto(row, extras)),
      externalFlow: result.external,
      fxEffect: result.fxEffect,
      residual: result.residual,
    },
    metrics: metrics
      ? {
          days: metrics.days,
          absoluteChange: result.change,
          twrPct: metrics.twrPct,
          maxDrawdownPct: metrics.maxDrawdownPct,
          currentDrawdownPct: metrics.currentDrawdownPct,
          cagrPct: metrics.cagrPct,
          projection: metrics.projection,
          skippedDays: metrics.skippedDays,
        }
      : null,
  };
}

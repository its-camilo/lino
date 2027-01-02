import { and, asc, eq, gte, lt, lte } from "drizzle-orm";
import {
  CurrencyCodeSchema,
  type RiskSectionDto,
  type RiskFreeRateDto,
} from "@lino/contracts";
import {
  add,
  bogotaDate,
  computeRiskIndicators,
  type Dec,
  dailyRiskFreeRate,
  dec,
  type DayState,
  type FxRateLookup,
  MONEY_SCALE,
  mul,
  type NodeDay,
  type PerformancePoint,
  resolveFxRate,
  round,
  sameCurrencyTail,
  subtreeMembers,
  subtreePoints,
  toFixed,
  totalPoints,
} from "@lino/core";
import { accounts, dailyAccountSnapshots, dailySnapshots, type DbTransaction } from "@lino/db";
import { ACCOUNT_ORDER } from "./accounts";
import { addTransactionFlows, type DayFlows, emptyDayFlows, loadTransactionsInRange } from "./snapshots";

// Indicadores de riesgo y rendimiento del análisis. Usa las mismas fechas que la variación:
// la base es el último snapshot antes del periodo y el final es el último snapshot o hoy en vivo.
// Cada consulta filtra por userId además de RLS.

const MS_PER_DAY = 86_400_000;

// Saldos y flujos de hoy, leídos en vivo (igual que buildAnalysis).
export interface LiveDay {
  netWorth: string;
  netExternal: Dec;
  // Valor propio y del subárbol de cada cuenta activa, en moneda nativa.
  nodes: ReadonlyMap<string, { own: string; subtree: string }>;
  // Flujos de hoy por cuenta, en moneda de la cuenta.
  flows: DayFlows;
}

export interface RiskAccount {
  id: string;
  name: string;
  parentId: string | null;
  isLiability: boolean;
  currency: string;
}

export interface RiskInput {
  tx: DbTransaction;
  userId: string;
  baseDate: string;
  endDate: string;
  live: boolean;
  today: string;
  nativeCurrency: string;
  rates: readonly FxRateLookup[];
  liveDay: LiveDay | null;
  accounts: readonly RiskAccount[];
  riskFree: { dto: RiskFreeRateDto; annualFraction: string | null };
}

export interface RiskBuild {
  section: RiskSectionDto;
  // Serie del patrimonio total con los ajustes de flujo. Sirve para los indicadores de riesgo y el TWR.
  totalPoints: PerformancePoint[];
  // Serie cruda del patrimonio y flujos de snapshot, sin ajustes por cuentas que aparecen. La proyección la usa:
  // con cajitas, una cuenta nueva no debe contar como aporte del resto del patrimonio.
  projectionPoints: PerformancePoint[];
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

function nativeOf(amount: Dec, currency: string, nativeCurrency: string, rates: readonly FxRateLookup[]): Dec {
  const rate = resolveFxRate(CurrencyCodeSchema.parse(currency), CurrencyCodeSchema.parse(nativeCurrency), rates);
  return round(mul(amount, dec(rate)), MONEY_SCALE);
}

// Sección sin datos: todos los indicadores salen como datos insuficientes. Se usa sin historial.
export function emptyRiskSection(riskFree: RiskFreeRateDto): RiskSectionDto {
  return { riskFree, total: computeRiskIndicators([], null), accounts: [] };
}

// Días de Bogotá entre dos fechas civiles, ambos extremos incluidos.
function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = shiftDate(day, 1)) days.push(day);
  return days;
}

// Flujos de los días que no tienen snapshot (por ejemplo, si falló el job nocturno). Se suman al siguiente
// día con snapshot, así el intervalo completo entra en el retorno. Conversión con las tasas de hoy.
async function loadGapFlows(
  input: RiskInput,
  pointDates: readonly string[],
): Promise<Map<string, DayFlows>> {
  const gapFlows = new Map<string, DayFlows>();
  const points = new Set(pointDates);
  const missing = new Set(daysBetween(shiftDate(input.baseDate, 1), input.endDate).filter((day) => !points.has(day)));
  if (missing.size === 0) return gapFlows;

  const txns = await loadTransactionsInRange(input.tx, input.userId, shiftDate(input.baseDate, 1), shiftDate(input.endDate, 1));
  const byTarget = new Map<string, typeof txns>();
  for (const txn of txns) {
    const day = bogotaDate(txn.occurredAt.toISOString());
    if (!missing.has(day)) continue;
    const target = pointDates.find((date) => date >= day);
    if (!target) continue;
    byTarget.set(target, [...(byTarget.get(target) ?? []), txn]);
  }

  for (const [target, rows] of byTarget) {
    const flows = emptyDayFlows();
    addTransactionFlows(flows, rows, input.rates, CurrencyCodeSchema.parse(input.nativeCurrency));
    gapFlows.set(target, flows);
  }
  return gapFlows;
}

// Suma los flujos de un día de la brecha a los nodos del día, convertidos a moneda nativa.
function addGapFlows(nodes: Map<string, NodeDay>, gap: DayFlows | undefined, input: RiskInput): void {
  if (!gap) return;
  for (const [id, flow] of gap.byAccount) {
    const node = nodes.get(id);
    if (!node) continue;
    const currency = input.accounts.find((account) => account.id === id)?.currency ?? input.nativeCurrency;
    nodes.set(id, {
      ...node,
      external: add(node.external, nativeOf(flow.external, currency, input.nativeCurrency, input.rates)),
      internal: add(node.internal, nativeOf(flow.internal, currency, input.nativeCurrency, input.rates)),
    });
  }
}

export async function buildRiskSection(input: RiskInput): Promise<RiskBuild> {
  const { tx, userId, baseDate, endDate, live, today } = input;

  // Snapshots del periodo, de la base al final (excluido hoy si es en vivo).
  const storedRows = await tx
    .select({
      date: dailySnapshots.date,
      netWorth: dailySnapshots.netWorth,
      netExternalFlow: dailySnapshots.netExternalFlow,
      nativeCurrency: dailySnapshots.nativeCurrency,
    })
    .from(dailySnapshots)
    .where(
      and(
        eq(dailySnapshots.userId, userId),
        gte(dailySnapshots.date, baseDate),
        live ? lt(dailySnapshots.date, today) : lte(dailySnapshots.date, endDate),
      ),
    )
    .orderBy(asc(dailySnapshots.date));

  const accountRows = await tx
    .select({
      accountId: dailyAccountSnapshots.accountId,
      date: dailyAccountSnapshots.date,
      ownBalanceLocal: dailyAccountSnapshots.ownBalanceLocal,
      subtreeBalanceNative: dailyAccountSnapshots.subtreeBalanceNative,
      fxRate: dailyAccountSnapshots.fxRate,
      externalFlowLocal: dailyAccountSnapshots.externalFlowLocal,
      internalFlowLocal: dailyAccountSnapshots.internalFlowLocal,
    })
    .from(dailyAccountSnapshots)
    .where(
      and(
        eq(dailyAccountSnapshots.userId, userId),
        gte(dailyAccountSnapshots.date, baseDate),
        live ? lt(dailyAccountSnapshots.date, today) : lte(dailyAccountSnapshots.date, endDate),
      ),
    );

  const pointDates = [...new Set([...storedRows.map((row) => row.date), ...(live ? [today] : [])])].sort();
  const gapFlows = await loadGapFlows(input, pointDates);

  const nodesByDate = new Map<string, Map<string, NodeDay>>();
  for (const row of accountRows) {
    const rate = dec(row.fxRate);
    const nodes = nodesByDate.get(row.date) ?? new Map<string, NodeDay>();
    nodes.set(row.accountId, {
      own: round(mul(dec(row.ownBalanceLocal), rate), MONEY_SCALE),
      subtree: dec(row.subtreeBalanceNative),
      external: round(mul(dec(row.externalFlowLocal), rate), MONEY_SCALE),
      internal: round(mul(dec(row.internalFlowLocal), rate), MONEY_SCALE),
    });
    nodesByDate.set(row.date, nodes);
  }

  const days: DayState[] = storedRows.map((row) => {
    const nodes = nodesByDate.get(row.date) ?? new Map<string, NodeDay>();
    const gap = gapFlows.get(row.date);
    const state = new Map(nodes);
    addGapFlows(state, gap, input);
    return {
      date: row.date,
      nativeCurrency: row.nativeCurrency,
      netWorth: dec(row.netWorth),
      netExternal: add(dec(row.netExternalFlow), gap?.netExternal ?? dec("0")),
      nodes: state,
    };
  });

  if (live && input.liveDay) {
    const liveDay = input.liveDay;
    const state = new Map<string, NodeDay>();
    for (const [id, value] of liveDay.nodes) {
      const flow = liveDay.flows.byAccount.get(id);
      const currency = input.accounts.find((account) => account.id === id)?.currency ?? input.nativeCurrency;
      state.set(id, {
        own: dec(value.own),
        subtree: dec(value.subtree),
        external: flow ? nativeOf(flow.external, currency, input.nativeCurrency, input.rates) : dec("0"),
        internal: flow ? nativeOf(flow.internal, currency, input.nativeCurrency, input.rates) : dec("0"),
      });
    }
    const gap = gapFlows.get(today);
    addGapFlows(state, gap, input);
    days.push({
      date: today,
      nativeCurrency: input.nativeCurrency,
      netWorth: dec(liveDay.netWorth),
      netExternal: add(liveDay.netExternal, gap?.netExternal ?? dec("0")),
      nodes: state,
    });
  }

  const series = sameCurrencyTail(days);
  const riskFreeDaily = input.riskFree.annualFraction === null ? null : dailyRiskFreeRate(input.riskFree.annualFraction);

  const total = totalPoints(series);
  const totalIndicators = computeRiskIndicators(total, riskFreeDaily);

  const parentById = new Map(input.accounts.map((account) => [account.id, account.parentId]));
  const byId = new Map(input.accounts.map((account) => [account.id, account]));
  const appearing = new Set(series.flatMap((day) => [...day.nodes.keys()]));

  // Pasivos raíz no aplican: su saldo es una deuda, no un patrimonio con rendimiento.
  const rootLiability = (id: string): boolean => {
    let cursor = byId.get(id);
    const seen = new Set<string>();
    while (cursor?.parentId && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      cursor = byId.get(cursor.parentId);
    }
    return cursor?.isLiability ?? false;
  };

  const accountsSection = treeOrder(input.accounts)
    .filter((account) => appearing.has(account.id) && !rootLiability(account.id))
    .map((account) => {
      const members = subtreeMembers(account.id, parentById);
      return {
        id: account.id,
        name: account.name,
        indicators: computeRiskIndicators(subtreePoints(series, account.id, members), riskFreeDaily),
      };
    });

  const projectionPoints: PerformancePoint[] = series.map((day) => ({
    date: day.date,
    netWorth: toFixed(day.netWorth, MONEY_SCALE),
    netExternalFlow: toFixed(day.netExternal, MONEY_SCALE),
  }));

  return {
    section: { riskFree: input.riskFree.dto, total: totalIndicators, accounts: accountsSection },
    totalPoints: total,
    projectionPoints,
  };
}

// Cuentas en el orden del árbol de Cuentas: raíces y hermanas en ACCOUNT_ORDER, cada hijo justo después de su padre.
// Una cuenta cuyo padre no está en la lista se trata como raíz.
function treeOrder(list: readonly RiskAccount[]): RiskAccount[] {
  const ids = new Set(list.map((account) => account.id));
  const childrenOf = new Map<string | null, RiskAccount[]>();
  for (const account of list) {
    const key = account.parentId !== null && ids.has(account.parentId) ? account.parentId : null;
    childrenOf.set(key, [...(childrenOf.get(key) ?? []), account]);
  }
  const ordered: RiskAccount[] = [];
  const visit = (parent: string | null) => {
    for (const account of childrenOf.get(parent) ?? []) {
      ordered.push(account);
      visit(account.id);
    }
  };
  visit(null);
  return ordered;
}

// Cuentas del usuario para el análisis de riesgo. Incluye archivadas: sus filas históricas también cuentan.
export async function listRiskAccounts(tx: DbTransaction, userId: string): Promise<RiskAccount[]> {
  const rows = await tx
    .select({
      id: accounts.id,
      name: accounts.name,
      parentId: accounts.parentId,
      isLiability: accounts.isLiability,
      currency: accounts.currency,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId))
    .orderBy(...ACCOUNT_ORDER);
  return rows;
}

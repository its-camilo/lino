import { add, dec, div, type Dec, mul, round, sub, toFixed } from "./decimal";

// Métricas de desempeño sobre la serie diaria del patrimonio neto. Los montos son texto decimal.
// La única excepción es el CAGR: la potencia con exponente fraccionario usa punto flotante, como el
// pronóstico de periodos.ts. Es una estimación, no un saldo.

export interface PerformancePoint {
  date: string;
  // Patrimonio neto del día en moneda nativa.
  netWorth: string;
  // Flujo externo neto del día (ingresos menos gastos). El primer punto no lo usa.
  netExternalFlow: string;
}

export interface ProjectionResult {
  // De dónde sale la tasa: el CAGR si hay 30 días o más; si no, el TWR del periodo sin anualizar.
  basis: "cagr" | "twr_periodo";
  ratePct: string;
  projectedNetWorth: string;
  // Rendimiento de cajitas y CDT sumado a la proyección. Lo llena el análisis; aquí siempre es null.
  yieldGain: string | null;
}

export interface PerformanceMetrics {
  // Días calendario entre el primer y el último punto.
  days: number;
  // Días calendario que se anualizan: desde el primer saldo positivo (inicio del primer retorno válido) hasta el último punto.
  cagrDays: number;
  // Crecimiento por tiempo ponderado acumulado, en porcentaje con 2 decimales.
  twrPct: string;
  // Peor caída desde un máximo previo del índice TWR. Cero o negativo.
  maxDrawdownPct: string;
  // Caída desde el máximo del índice TWR hasta el último punto. Cero o negativo.
  currentDrawdownPct: string;
  // Null si el tramo que se anualiza tiene menos de 30 días.
  cagrPct: string | null;
  projection: ProjectionResult;
  // Días sin retorno definido (saldo previo o denominador no positivo). No cuentan como retorno.
  skippedDays: number;
  // Duración de la peor caída: días desde su pico previo hasta la recuperación, o hasta el último punto si sigue abierta.
  maxDrawdownDays: number;
  // Pico y recuperación de la peor caída. Null si no hubo caída.
  maxDrawdownPeakDate: string | null;
  maxDrawdownRecoveryDate: string | null;
  // True si la peor caída aún no se recupera al último punto.
  maxDrawdownOngoing: boolean;
}

// Retorno de un intervalo entre dos puntos consecutivos de la serie.
export interface DailyReturn {
  // Día final del intervalo y día inicial.
  date: string;
  prevDate: string;
  // Días calendario del intervalo. Vale 1 en un día normal; más si faltaron snapshots.
  gapDays: number;
  // Retorno como fracción, o null si el intervalo no tiene retorno definido.
  fraction: Dec | null;
}

const RETURN_SCALE = 12;
const CAGR_MIN_DAYS = 30;
const PROJECTION_DAYS = 365;
const MS_PER_DAY = 86_400_000;
const ONE = dec("1");
const ZERO = dec("0");

export function calendarDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / MS_PER_DAY);
}

export function toPct(fraction: Dec): string {
  return toFixed(round(mul(fraction, dec("100")), 2), 2);
}

// Comparación de decimales con escalas distintas.
function compare(a: Dec, b: Dec): number {
  const scale = Math.max(a.s, b.s);
  const x = a.n * 10n ** BigInt(scale - a.s);
  const y = b.n * 10n ** BigInt(scale - b.s);
  return x < y ? -1 : x > y ? 1 : 0;
}

// Retornos de cada intervalo. Un intervalo no tiene retorno si el patrimonio previo no es positivo
// o si el denominador V_{t−1} + F_t no es positivo. Así el tramo inicial sin capital no cuenta como cero.
// Fórmula: r_t = (V_t − V_{t−1} − F_t) / (V_{t−1} + F_t).
export function dailyReturns(points: readonly PerformancePoint[]): DailyReturn[] {
  const returns: DailyReturn[] = [];
  for (let t = 1; t < points.length; t++) {
    const before = points[t - 1]!;
    const after = points[t]!;
    const prev = dec(before.netWorth);
    const current = dec(after.netWorth);
    const flow = dec(after.netExternalFlow);

    const denominator = add(prev, flow);
    const defined = prev.n > 0n && denominator.n > 0n;
    const fraction = defined ? div(sub(sub(current, prev), flow), denominator, RETURN_SCALE) : null;

    returns.push({ date: after.date, prevDate: before.date, gapDays: calendarDays(before.date, after.date), fraction });
  }
  return returns;
}

interface Episode {
  peakValue: Dec;
  peakDate: string;
  recoveryDate: string | null;
}

// Métricas de desempeño del periodo. Los puntos van en orden cronológico y el primero es el inicio.
// Devuelve null si hay menos de dos puntos: sin dos días no hay retorno que medir.
//
// TWR: los retornos de dailyReturns encadenados en un índice que empieza en 1. Los días sin retorno
// no cambian el índice.
export function computePerformance(points: readonly PerformancePoint[]): PerformanceMetrics | null {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || points.length < 2) return null;

  let index = ONE;
  let peak = ONE;
  let peakDate = first.date;
  let maxDrawdown = ZERO;
  let episode: Episode | null = null;
  let skippedDays = 0;

  for (const day of dailyReturns(points)) {
    if (day.fraction === null) skippedDays += 1;
    index = round(mul(index, add(ONE, day.fraction ?? ZERO)), RETURN_SCALE);
    // Un índice igual al máximo también actualiza la fecha: así la caída se mide desde el último día en ese máximo.
    if (compare(index, peak) >= 0) {
      peak = index;
      peakDate = day.date;
    }

    const drawdown = sub(div(index, peak, RETURN_SCALE), ONE);
    if (compare(drawdown, maxDrawdown) < 0) {
      maxDrawdown = drawdown;
      episode = { peakValue: peak, peakDate, recoveryDate: null };
    } else if (episode !== null && episode.recoveryDate === null && compare(index, episode.peakValue) >= 0) {
      episode.recoveryDate = day.date;
    }
  }

  const twrFraction = sub(index, ONE);
  const currentDrawdown = sub(div(index, peak, RETURN_SCALE), ONE);
  const days = calendarDays(first.date, last.date);
  // Los días sin patrimonio previo no tienen retorno, así que el tiempo anualizado empieza en el primer saldo positivo.
  const capitalStart = points.find((point) => dec(point.netWorth).n > 0n)?.date ?? last.date;
  const cagrDays = calendarDays(capitalStart, last.date);

  // CAGR = (1 + TWR)^(365 / días) − 1. Solo con 30 días o más y con índice positivo.
  const growth = 1 + Number(toFixed(twrFraction, RETURN_SCALE));
  const cagr = cagrDays >= CAGR_MIN_DAYS && growth > 0 ? Math.pow(growth, PROJECTION_DAYS / cagrDays) - 1 : null;
  const cagrFraction = cagr === null ? null : dec(cagr.toFixed(RETURN_SCALE));

  const netWorthNow = dec(last.netWorth);
  const projection: ProjectionResult =
    cagrFraction !== null
      ? projectionFrom("cagr", cagrFraction, netWorthNow)
      : projectionFrom("twr_periodo", twrFraction, netWorthNow);

  return {
    days,
    cagrDays,
    twrPct: toPct(twrFraction),
    maxDrawdownPct: toPct(maxDrawdown),
    currentDrawdownPct: toPct(currentDrawdown),
    cagrPct: cagrFraction === null ? null : toPct(cagrFraction),
    projection,
    skippedDays,
    maxDrawdownDays: episode ? calendarDays(episode.peakDate, episode.recoveryDate ?? last.date) : 0,
    maxDrawdownPeakDate: episode?.peakDate ?? null,
    maxDrawdownRecoveryDate: episode?.recoveryDate ?? null,
    maxDrawdownOngoing: episode !== null && episode.recoveryDate === null,
  };
}

function projectionFrom(basis: ProjectionResult["basis"], rate: Dec, netWorth: Dec): ProjectionResult {
  return {
    basis,
    ratePct: toPct(rate),
    projectedNetWorth: toFixed(round(mul(netWorth, add(ONE, rate)), 4), 4),
    yieldGain: null,
  };
}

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
  // Crecimiento por tiempo ponderado acumulado, en porcentaje con 2 decimales.
  twrPct: string;
  // Peor caída desde un máximo previo del índice TWR. Cero o negativo.
  maxDrawdownPct: string;
  // Caída desde el máximo del índice TWR hasta el último punto. Cero o negativo.
  currentDrawdownPct: string;
  // Null si el periodo tiene menos de 30 días.
  cagrPct: string | null;
  projection: ProjectionResult;
  // Días con denominador cero o negativo. Su retorno se toma como cero.
  skippedDays: number;
}

const RETURN_SCALE = 12;
const CAGR_MIN_DAYS = 30;
const PROJECTION_DAYS = 365;
const MS_PER_DAY = 86_400_000;
const ONE = dec("1");
const ZERO = dec("0");

function calendarDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / MS_PER_DAY);
}

function toPct(fraction: Dec): string {
  return toFixed(round(mul(fraction, dec("100")), 2), 2);
}

// Comparación de decimales con escalas distintas.
function compare(a: Dec, b: Dec): number {
  const scale = Math.max(a.s, b.s);
  const x = a.n * 10n ** BigInt(scale - a.s);
  const y = b.n * 10n ** BigInt(scale - b.s);
  return x < y ? -1 : x > y ? 1 : 0;
}

// Métricas de desempeño del periodo. Los puntos van en orden cronológico y el primero es el inicio.
// Devuelve null si hay menos de dos puntos: sin dos días no hay retorno que medir.
//
// TWR diario: r_t = (V_t − V_{t−1} − F_t) / (V_{t−1} + F_t), encadenado en un índice que empieza en 1.
// Un día con denominador ≤ 0 (patrimonio neto nulo o negativo) no tiene retorno definido: se cuenta en skippedDays.
export function computePerformance(points: readonly PerformancePoint[]): PerformanceMetrics | null {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || points.length < 2) return null;

  let index = ONE;
  let peak = ONE;
  let maxDrawdown = ZERO;
  let skippedDays = 0;

  for (let t = 1; t < points.length; t++) {
    const prev = dec(points[t - 1]!.netWorth);
    const current = dec(points[t]!.netWorth);
    const flow = dec(points[t]!.netExternalFlow);

    const denominator = add(prev, flow);
    let daily = ZERO;
    if (denominator.n <= 0n) {
      skippedDays += 1;
    } else {
      daily = div(sub(sub(current, prev), flow), denominator, RETURN_SCALE);
    }

    index = round(mul(index, add(ONE, daily)), RETURN_SCALE);
    if (compare(index, peak) > 0) peak = index;
    const drawdown = sub(div(index, peak, RETURN_SCALE), ONE);
    if (compare(drawdown, maxDrawdown) < 0) maxDrawdown = drawdown;
  }

  const twrFraction = sub(index, ONE);
  const currentDrawdown = sub(div(index, peak, RETURN_SCALE), ONE);
  const days = calendarDays(first.date, last.date);

  // CAGR = (1 + TWR)^(365 / días) − 1. Solo con 30 días o más y con índice positivo.
  const growth = 1 + Number(toFixed(twrFraction, RETURN_SCALE));
  const cagr = days >= CAGR_MIN_DAYS && growth > 0 ? Math.pow(growth, PROJECTION_DAYS / days) - 1 : null;
  const cagrFraction = cagr === null ? null : dec(cagr.toFixed(RETURN_SCALE));

  const netWorthNow = dec(last.netWorth);
  const projection: ProjectionResult =
    cagrFraction !== null
      ? projectionFrom("cagr", cagrFraction, netWorthNow)
      : projectionFrom("twr_periodo", twrFraction, netWorthNow);

  return {
    days,
    twrPct: toPct(twrFraction),
    maxDrawdownPct: toPct(maxDrawdown),
    currentDrawdownPct: toPct(currentDrawdown),
    cagrPct: cagrFraction === null ? null : toPct(cagrFraction),
    projection,
    skippedDays,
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

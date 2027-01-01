import { type DailySnapshot, DateOnlySchema, type PeriodKey } from "@lino/contracts";
import { abs, dec, div, isZero, MONEY_SCALE, mul, round, sub, toFixed } from "./decimal";

// Fechas civiles YYYY-MM-DD, ambos extremos incluidos.
export interface PeriodRange {
  start: string;
  end: string;
}

// Colombia usa UTC-05:00 todo el año y no tiene horario de verano. Un desfase fijo basta.
const BOGOTA_OFFSET_HOURS = -5;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

// Fecha civil de Bogotá para un instante ISO.
export function bogotaDate(nowIso: string): string {
  const instant = Date.parse(nowIso);
  if (Number.isNaN(instant)) throw new Error(`Instante inválido: "${nowIso}"`);
  return new Date(instant + BOGOTA_OFFSET_HOURS * MS_PER_HOUR).toISOString().slice(0, 10);
}

function parts(date: string): { y: number; m: number; d: number } {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { y, m, d };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(date: string, days: number): string {
  const { y, m, d } = parts(date);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// Resta meses sin salirse del mes destino: 31 de marzo menos un mes es 28 o 29 de febrero.
function addMonths(date: string, months: number): string {
  const { y, m, d } = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

// Rango del periodo. El final es hoy (hora de Bogotá).
//   1S: últimos 7 días · 1M: último mes calendario · MTD: desde el día 1 del mes
//   1A: último año · YTD: desde el 1 de enero · custom: fechas dadas.
export function resolvePeriodRange(
  period: PeriodKey,
  nowIso: string,
  custom?: PeriodRange,
): PeriodRange {
  if (period === "custom") {
    if (!custom) throw new Error("El periodo personalizado requiere fechas inicio y fin");
    const start = DateOnlySchema.parse(custom.start);
    const end = DateOnlySchema.parse(custom.end);
    if (start > end) throw new Error("El inicio del periodo no puede ser posterior al fin");
    return { start, end };
  }

  const today = bogotaDate(nowIso);
  const { y, m } = parts(today);
  const monthStart = `${y}-${String(m).padStart(2, "0")}-01`;
  const yearStart = `${y}-01-01`;

  switch (period) {
    case "1S":
      return { start: addDays(today, -7), end: today };
    case "1M":
      return { start: addMonths(today, -1), end: today };
    case "MTD":
      return { start: monthStart, end: today };
    case "1A":
      return { start: addMonths(today, -12), end: today };
    case "YTD":
      return { start: yearStart, end: today };
  }
}

export interface VariationResult {
  startValue: string;
  endValue: string;
  absoluteChange: string;
  // Null si el valor inicial es cero.
  percentChange: string | null;
}

// Variación del netWorth entre el primer y el último snapshot (por fecha).
// Devuelve null si no hay snapshots.
export function computeVariation(
  snapshots: readonly Pick<DailySnapshot, "date" | "netWorth">[],
): VariationResult | null {
  if (snapshots.length === 0) return null;

  const sorted = [...snapshots].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const first = dec(sorted[0]!.netWorth);
  const last = dec(sorted[sorted.length - 1]!.netWorth);
  const change = sub(last, first);

  // Porcentaje = cambio / |inicio| × 100, con 2 decimales.
  const percent = isZero(first)
    ? null
    : toFixed(round(mul(div(change, abs(first), 8), dec("100")), 2), 2);

  return {
    startValue: toFixed(first, MONEY_SCALE),
    endValue: toFixed(last, MONEY_SCALE),
    absoluteChange: toFixed(change, MONEY_SCALE),
    percentChange: percent,
  };
}

export type ForecastTrend = "positiva" | "estable" | "negativa";

export interface ForecastResult {
  trend: ForecastTrend;
  // Cambio mensual estimado sobre el valor medio de la ventana. Null si el valor medio es cero.
  monthlyChangePct: string | null;
  // Valor proyectado a 30 días después del último snapshot.
  projectedNetWorth: string;
  // Crecimiento por rendimiento de cajitas y CDT. Null si el usuario no tiene cuentas con rendimiento.
  yieldGrowth: YieldGrowth | null;
}

export interface YieldGrowth {
  // Saldo hoy de las cuentas con rendimiento, en moneda nativa.
  balance: string;
  // Rendimiento proyectado a 30 días, en moneda nativa.
  gain: string;
}

const FORECAST_WINDOW_DAYS = 30;
const TREND_THRESHOLD_PCT = 1;

// Regresión lineal del netWorth sobre los últimos 30 días, proyectada 30 días.
// Usa números de punto flotante: es una estimación, no un saldo. Los saldos siguen en decimales.
// Necesita al menos 2 snapshots en la ventana; si no, devuelve null.
export function computeForecast(
  snapshots: readonly Pick<DailySnapshot, "date" | "netWorth">[],
): ForecastResult | null {
  const sorted = [...snapshots].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const latest = sorted[sorted.length - 1];
  if (!latest) return null;

  const windowStart = addDays(latest.date, -FORECAST_WINDOW_DAYS);
  const recent = sorted.filter((s) => s.date >= windowStart);
  if (recent.length < 2) return null;

  const origin = Date.parse(recent[0]!.date);
  const xs = recent.map((s) => (Date.parse(s.date) - origin) / MS_PER_DAY);
  const ys = recent.map((s) => Number(s.netWorth));

  const n = xs.length;
  const meanX = xs.reduce((acc, x) => acc + x, 0) / n;
  const meanY = ys.reduce((acc, y) => acc + y, 0) / n;

  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    covariance += (xs[i]! - meanX) * (ys[i]! - meanY);
    variance += (xs[i]! - meanX) ** 2;
  }
  const slope = covariance / variance;

  const lastX = (Date.parse(latest.date) - origin) / MS_PER_DAY;
  const projected = meanY + slope * (lastX + FORECAST_WINDOW_DAYS - meanX);
  const projectedNetWorth = projected.toFixed(MONEY_SCALE);

  if (meanY === 0) {
    const trend: ForecastTrend = slope > 0 ? "positiva" : slope < 0 ? "negativa" : "estable";
    return { trend, monthlyChangePct: null, projectedNetWorth, yieldGrowth: null };
  }

  const monthlyPct = ((slope * FORECAST_WINDOW_DAYS) / Math.abs(meanY)) * 100;
  const trend: ForecastTrend =
    monthlyPct > TREND_THRESHOLD_PCT ? "positiva" : monthlyPct < -TREND_THRESHOLD_PCT ? "negativa" : "estable";

  return { trend, monthlyChangePct: monthlyPct.toFixed(2), projectedNetWorth, yieldGrowth: null };
}

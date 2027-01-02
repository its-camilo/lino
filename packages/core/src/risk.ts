import type { Indicator, RiskIndicatorsDto } from "@lino/contracts";
import { cmp, type Dec, toFixed } from "./decimal";
import { computePerformance, dailyReturns, type PerformancePoint, toPct } from "./performance";

// Indicadores de riesgo y rendimiento sobre la serie de patrimonio de un periodo (total o de una cuenta).
// Los retornos y el TWR son decimales exactos. Volatilidad, Sharpe, Sortino y ratios usan punto flotante:
// son estadísticas sobre retornos, no saldos.

export const RISK_FREE_MISSING_REASON = "Falta la tasa libre de riesgo. Configúrala en Perfil → Ajustes.";
// Mínimos de datos. Los de retorno cuentan días con retorno definido; el CAGR y Calmar cuentan días calendario
// desde el primer saldo positivo.
export const MIN_RETURN_DAYS = 1;
export const MIN_SAMPLE_DAYS = 7;
export const MIN_CALENDAR_DAYS = 30;

const ANNUALIZATION = Math.sqrt(365);
const ZERO_SPREAD = 1e-12;

function insufficient<T>(required: number, available: number): Indicator<T> {
  return { status: "insufficient", required, available };
}

function na<T>(reason: string): Indicator<T> {
  return { status: "na", reason };
}

function ok<T>(value: T): Indicator<T> {
  return { status: "ok", value };
}

// Dos decimales sin "-0,00".
function fixed(value: number): string {
  const text = value.toFixed(2);
  return text === "-0.00" ? "0.00" : text;
}

// riskFreeDaily: tasa libre de riesgo diaria en fracción, o null si no hay una tasa verificada.
export function computeRiskIndicators(points: readonly PerformancePoint[], riskFreeDaily: number | null): RiskIndicatorsDto {
  const metrics = computePerformance(points);
  const returns = dailyReturns(points);
  const valid = returns.flatMap((day) => (day.fraction === null ? [] : [{ date: day.date, fraction: day.fraction, gapDays: day.gapDays }]));
  const sample = valid.filter((day) => day.gapDays === 1);

  const returnDays = valid.length;
  const sampleDays = sample.length;
  const span = metrics?.cagrDays ?? 0;
  const values = sample.map((day) => Number(toFixed(day.fraction, 12)));
  const n = values.length;
  const mean = n > 0 ? values.reduce((sum, value) => sum + value, 0) / n : 0;
  const variance = n >= 2 ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1) : 0;
  const sd = Math.sqrt(variance);
  const rf = riskFreeDaily ?? 0;
  const downside = Math.sqrt(values.reduce((sum, value) => sum + Math.min(value - rf, 0) ** 2, 0) / Math.max(n, 1));

  const sampleNeeds = sampleDays < MIN_SAMPLE_DAYS ? insufficient<string>(MIN_SAMPLE_DAYS, sampleDays) : null;
  const sdZero = sd < ZERO_SPREAD;

  const twr = returnDays < MIN_RETURN_DAYS || metrics === null
    ? insufficient<string>(MIN_RETURN_DAYS, returnDays)
    : ok(metrics.twrPct);

  let cagr: Indicator<string>;
  if (span < MIN_CALENDAR_DAYS) cagr = insufficient(MIN_CALENDAR_DAYS, span);
  else if (metrics?.cagrPct == null) cagr = na("El periodo no se puede anualizar.");
  else cagr = ok(metrics.cagrPct);

  let maxDrawdown: RiskIndicatorsDto["maxDrawdown"];
  if (returnDays < MIN_RETURN_DAYS || metrics === null) {
    maxDrawdown = insufficient(MIN_RETURN_DAYS, returnDays);
  } else if (Number(metrics.maxDrawdownPct) === 0 || metrics.maxDrawdownPeakDate === null) {
    // Sin caídas el máximo drawdown es 0,00 %. No hay pico ni fechas que mostrar.
    maxDrawdown = ok({ pct: "0.00", currentPct: metrics.currentDrawdownPct, peakDate: null, recoveryDate: null, ongoing: false, durationDays: 0 });
  } else {
    maxDrawdown = ok({
      pct: metrics.maxDrawdownPct,
      currentPct: metrics.currentDrawdownPct,
      peakDate: metrics.maxDrawdownPeakDate,
      recoveryDate: metrics.maxDrawdownRecoveryDate,
      ongoing: metrics.maxDrawdownOngoing,
      durationDays: metrics.maxDrawdownDays,
    });
  }

  let calmar: Indicator<string>;
  if (span < MIN_CALENDAR_DAYS) calmar = insufficient(MIN_CALENDAR_DAYS, span);
  else if (metrics === null || Number(metrics.maxDrawdownPct) === 0) calmar = na("Sin caídas en el periodo, Calmar no aplica.");
  else if (metrics.cagrPct === null) calmar = na("El periodo no se puede anualizar.");
  else calmar = ok(fixed(Number(metrics.cagrPct) / Math.abs(Number(metrics.maxDrawdownPct))));

  // Una volatilidad de cero es un valor válido: rendimientos iguales no oscilan.
  let volatility: Indicator<string>;
  if (sampleNeeds) volatility = sampleNeeds;
  else volatility = ok(fixed(sd * ANNUALIZATION * 100));

  let sharpe: Indicator<string>;
  let sortino: Indicator<string>;
  if (sampleNeeds) {
    sharpe = sampleNeeds;
    sortino = sampleNeeds;
  } else if (riskFreeDaily === null) {
    sharpe = na(RISK_FREE_MISSING_REASON);
    sortino = na(RISK_FREE_MISSING_REASON);
  } else {
    if (sdZero) sharpe = na("Los rendimientos no varían, así que Sharpe no aplica.");
    else sharpe = ok(fixed(((mean - rf) / sd) * ANNUALIZATION));

    if (downside < ZERO_SPREAD) sortino = na("Ningún día queda por debajo de la tasa libre de riesgo, así que Sortino no aplica.");
    else sortino = ok(fixed(((mean - rf) / downside) * ANNUALIZATION));
  }

  const extreme = (pick: (a: Dec, b: Dec) => boolean) => {
    let best: { date: string; fraction: Dec } | null = null;
    for (const day of sample) {
      if (best === null || pick(day.fraction, best.fraction)) best = { date: day.date, fraction: day.fraction };
    }
    return best;
  };
  const best = extreme((a, b) => cmp(a, b) > 0);
  const worst = extreme((a, b) => cmp(a, b) < 0);
  const bestDay = best === null ? insufficient<{ pct: string; date: string }>(MIN_RETURN_DAYS, sampleDays) : ok({ pct: toPct(best.fraction), date: best.date });
  const worstDay = worst === null ? insufficient<{ pct: string; date: string }>(MIN_RETURN_DAYS, sampleDays) : ok({ pct: toPct(worst.fraction), date: worst.date });

  const positives = values.filter((value) => value > 0).length;
  const positiveDays = sampleDays < MIN_RETURN_DAYS ? insufficient<string>(MIN_RETURN_DAYS, sampleDays) : ok(fixed((positives / n) * 100));

  return {
    returnDays,
    sampleDays,
    skippedDays: returns.length - returnDays,
    twr,
    cagr,
    volatility,
    sharpe,
    sortino,
    maxDrawdown,
    calmar,
    bestDay,
    worstDay,
    positiveDays,
  };
}

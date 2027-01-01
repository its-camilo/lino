import { abs, add, dec, type Dec, div, isZero, mul, round, sub, toFixed } from "./decimal";
import { growthDays, projectBalance } from "./accrual";
import { computeForecast, type ForecastResult } from "./periods";

// Previsiones con rendimiento. Las cuentas con rendimiento (cajitas y CDT) crecen con su tasa;
// el resto del patrimonio sigue la tendencia histórica. Así nada se cuenta dos veces.

export interface YieldPosition {
  // Saldo propio de hoy, en moneda nativa.
  balance: string;
  annualRateEa: string;
  startDate?: string;
  maturityDate?: string;
}

const FORECAST_DAYS = 30;
const TREND_THRESHOLD_PCT = 1;

// Saldo de una cuenta con rendimiento dentro de `horizonDays`. Un CDT deja de crecer en su vencimiento.
export function projectYieldBalance(position: YieldPosition, today: string, horizonDays: number): string {
  return projectBalance(position.balance, position.annualRateEa, growthDays(position, today, horizonDays));
}

function sumDecimals(values: readonly string[]): Dec {
  return values.reduce((acc, value) => add(acc, dec(value)), dec("0"));
}

// Cambio porcentual con 2 decimales. Null si el valor de partida es cero.
function percentChange(from: Dec, to: Dec): string | null {
  if (isZero(from)) return null;
  return toFixed(round(mul(div(sub(to, from), abs(from), 8), dec("100")), 2), 2);
}

// Tendencia con el mismo umbral de ±1 % mensual. Sin cambio porcentual (saldo cero), compara los montos.
function trendOf(monthlyPct: string | null, from: Dec, to: Dec): ForecastResult["trend"] {
  if (monthlyPct === null) {
    const diff = sub(to, from);
    return diff.n > 0n ? "positiva" : diff.n < 0n ? "negativa" : "estable";
  }
  const pct = Number(monthlyPct);
  return pct > TREND_THRESHOLD_PCT ? "positiva" : pct < -TREND_THRESHOLD_PCT ? "negativa" : "estable";
}

// Previsión a 30 días del patrimonio neto.
//   rest: serie del patrimonio sin las cuentas con rendimiento. Su último punto es hoy.
//   netWorthNow: patrimonio neto de hoy, con rendimientos.
// Sin cuentas con rendimiento devuelve lo de siempre: computeForecast sobre la serie completa.
// Con cuentas con rendimiento, el resto sigue su tendencia (o queda plano sin historial) y las cuentas
// con rendimiento crecen con su tasa. El cambio mensual y la tendencia salen del total proyectado.
export function computeYieldForecast(
  rest: readonly { date: string; netWorth: string }[],
  netWorthNow: string,
  positions: readonly YieldPosition[],
  today: string,
): ForecastResult | null {
  if (positions.length === 0) return computeForecast(rest);

  const restTrend = computeForecast(rest);
  const now = dec(netWorthNow);
  const yieldNow = sumDecimals(positions.map((p) => p.balance));
  const yieldAtHorizon = sumDecimals(positions.map((p) => projectYieldBalance(p, today, FORECAST_DAYS)));
  const restNow = sub(now, yieldNow);
  const restAtHorizon = restTrend ? dec(restTrend.projectedNetWorth) : restNow;

  const projected = add(restAtHorizon, yieldAtHorizon);
  const monthlyChangePct = percentChange(now, projected);

  return {
    trend: trendOf(monthlyChangePct, now, projected),
    monthlyChangePct,
    projectedNetWorth: toFixed(projected, 4),
    yieldGrowth: {
      balance: toFixed(yieldNow, 4),
      gain: toFixed(sub(yieldAtHorizon, yieldNow), 4),
    },
  };
}

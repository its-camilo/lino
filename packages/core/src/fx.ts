import { type CurrencyCode, type FxRate, DatosGovTrmRowSchema, DateOnlySchema } from "@lino/contracts";
import { dec, div, MONEY_SCALE, mul, RATE_SCALE, round, toFixed } from "./decimal";

// Tasas de una sola fecha. Quien llama filtra por fecha antes de resolver.
export type FxRateLookup = Pick<FxRate, "baseCurrency" | "quoteCurrency" | "rate">;

// Monedas intermedias para cruzar pares sin tasa directa, en orden de preferencia.
const PIVOT_CURRENCIES: readonly CurrencyCode[] = ["USD", "COP"];

export class FxRateNotFoundError extends Error {
  constructor(from: string, to: string) {
    super(`No hay tasa de ${from} a ${to} para la fecha consultada`);
    this.name = "FxRateNotFoundError";
  }
}

// Tasa de `from` a `to` como texto con RATE_SCALE decimales.
// Orden: igual moneda, directa, inversa, y luego cruce por USD o COP.
export function resolveFxRate(from: CurrencyCode, to: CurrencyCode, rates: readonly FxRateLookup[]): string {
  if (from === to) return toFixed(dec("1"), RATE_SCALE);

  const leg = legRate(from, to, rates);
  if (leg) return toFixed(leg, RATE_SCALE);

  for (const pivot of PIVOT_CURRENCIES) {
    if (pivot === from || pivot === to) continue;
    const first = legRate(from, pivot, rates);
    const second = first && legRate(pivot, to, rates);
    if (first && second) return toFixed(round(mul(first, second), RATE_SCALE), RATE_SCALE);
  }

  throw new FxRateNotFoundError(from, to);
}

// Tasa directa o inversa de un solo tramo. Undefined si no existe.
function legRate(from: string, to: string, rates: readonly FxRateLookup[]) {
  const direct = rates.find((r) => r.baseCurrency === from && r.quoteCurrency === to);
  if (direct) return dec(direct.rate);

  const inverse = rates.find((r) => r.baseCurrency === to && r.quoteCurrency === from);
  if (inverse) return div(dec("1"), dec(inverse.rate), RATE_SCALE);

  return undefined;
}

// Convierte un monto de texto decimal. El resultado tiene MONEY_SCALE decimales.
export function convertAmount(
  amount: string,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: readonly FxRateLookup[],
): string {
  const rate = resolveFxRate(from, to, rates);
  return toFixed(round(mul(dec(amount), dec(rate)), MONEY_SCALE), MONEY_SCALE);
}

// Convierte filas de datos.gov.co (TRM) a FxRate. Una fila por día: la fecha es `vigenciadesde`.
export function parseDatosGovTrm(rows: readonly unknown[]): FxRate[] {
  return DatosGovTrmRowSchema.array()
    .parse(rows)
    .map((row) => ({
      date: DateOnlySchema.parse(row.vigenciadesde.slice(0, 10)),
      baseCurrency: "USD",
      quoteCurrency: "COP",
      rate: row.valor,
      source: "datos.gov.co",
    }));
}

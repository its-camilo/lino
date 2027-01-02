import { z } from "@lino/contracts";
import { add, dec, div, type Dec, mul, toFixed } from "./decimal";

// Tasa libre de riesgo automática para COP: tasa de interés de los interbancarios activos overnight en pesos.
// La Superintendencia Financiera la publica como efectiva anual. Fuente: datos.gov.co, conjunto axk9-g2nh.
export const SUPERFINANCIERA_SOURCE =
  "Superintendencia Financiera de Colombia, Tasas de interés de captación y operaciones del mercado monetario (datos.gov.co)";
export const SUPERFINANCIERA_URL = "https://www.datos.gov.co/d/axk9-g2nh";

// Filtro del conjunto: uca = '4' (interbancarios activos) y subcuenta = '20' (overnight en pesos).
export const SUPERFINANCIERA_FILTER = { uca: "4", subcuenta: "20" } as const;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAYS_PER_YEAR = 365;

// Socrata puede mandar los montos como número o como texto.
const NumberText = z.union([z.string(), z.number()]).transform((value) => String(value));
const OvernightRowSchema = z.object({
  fechacorte: z.string(),
  tasa: NumberText,
  monto: NumberText,
});

export interface OvernightAverage {
  // Fecha de corte usada, YYYY-MM-DD.
  date: string;
  // Tasa E.A. como fracción con 6 decimales: "0.124595" equivale a 12,4595 %.
  annualFraction: string;
  // Filas del día usadas en el promedio.
  rows: number;
}

function parseOrNull(text: string): Dec | null {
  try {
    return dec(text);
  } catch {
    return null;
  }
}

// Promedio ponderado por monto de la última fecha de corte no futura: sum(tasa·monto) / sum(monto).
// Las filas sin monto positivo, con fecha futura o con número inválido se ignoran. Null si no queda ninguna.
export function overnightAverageRate(rows: readonly unknown[], asOf: string): OvernightAverage | null {
  const valid: { date: string; rate: Dec; amount: Dec }[] = [];

  for (const raw of rows) {
    const parsed = OvernightRowSchema.safeParse(raw);
    if (!parsed.success) continue;

    const date = parsed.data.fechacorte.slice(0, 10);
    if (!DATE_ONLY.test(date) || date > asOf) continue;

    const rate = parseOrNull(parsed.data.tasa);
    const amount = parseOrNull(parsed.data.monto);
    if (!rate || !amount || rate.n < 0n || amount.n <= 0n) continue;

    valid.push({ date, rate, amount });
  }

  const latest = valid.reduce<string | null>((max, row) => (max === null || row.date > max ? row.date : max), null);
  if (latest === null) return null;

  let weighted = dec("0");
  let total = dec("0");
  let count = 0;
  for (const row of valid) {
    if (row.date !== latest) continue;
    weighted = add(weighted, mul(row.rate, row.amount));
    total = add(total, row.amount);
    count += 1;
  }

  // Porcentaje con 8 decimales y luego fracción con 6: 12,4595 % -> 0.124595.
  const percent = div(weighted, total, 8);
  const fraction = div(percent, dec("100"), 6);
  return { date: latest, annualFraction: toFixed(fraction, 6), rows: count };
}

// Tasa diaria equivalente a una tasa E.A.: (1 + rf)^(1/365) − 1. Usa punto flotante, como el CAGR.
export function dailyRiskFreeRate(annualFraction: string): number {
  return Math.pow(1 + Number(annualFraction), 1 / DAYS_PER_YEAR) - 1;
}

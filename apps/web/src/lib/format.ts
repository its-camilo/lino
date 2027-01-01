import { dec, div, mul, toFixed } from "@lino/core";

const SYMBOLS: Readonly<Record<string, string>> = { COP: "$", USD: "US$" };
const DECIMALS: Readonly<Record<string, number>> = { COP: 0, USD: 2 };

// Agrupa miles con punto, como en es-CO, sin pasar por `number`.
function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

// Formatea texto decimal con separadores es-CO. El redondeo lo hace el núcleo decimal.
export function formatNumber(value: string, decimals: number): string {
  const fixed = toFixed(dec(value), decimals);
  const negative = fixed.startsWith("-");
  const [intPart = "0", fracPart] = (negative ? fixed.slice(1) : fixed).split(".");
  const body = groupThousands(intPart) + (fracPart ? `,${fracPart}` : "");
  return negative ? `-${body}` : body;
}

export function formatMoney(value: string, currency: string, options: { signed?: boolean } = {}): string {
  const decimals = DECIMALS[currency] ?? 2;
  const number = formatNumber(value, decimals);
  const symbol = SYMBOLS[currency] ?? currency;

  if (number.startsWith("-")) return `-${symbol} ${number.slice(1)}`;
  const isZero = dec(value).n === 0n;
  return options.signed && !isZero ? `+${symbol} ${number}` : `${symbol} ${number}`;
}

// Porcentaje de texto ("3.20" -> "3,20 %"). Null muestra un guion.
export function formatPercent(value: string | null, options: { signed?: boolean } = {}): string {
  if (value === null) return "—";
  const negative = value.startsWith("-");
  const [intPart = "0", fracPart = "00"] = (negative ? value.slice(1) : value).split(".");
  const body = `${intPart},${fracPart.padEnd(2, "0")} %`;
  if (negative) return `-${body}`;
  return options.signed && dec(value).n !== 0n ? `+${body}` : body;
}

// Puntos porcentuales con una decimal: "1.1" -> "1,1 pp". Con signed, los positivos llevan "+".
export function formatPoints(value: string, options: { signed?: boolean } = {}): string {
  const body = `${formatNumber(value, 1)} pp`;
  if (value.startsWith("-")) return body;
  return options.signed && dec(value).n !== 0n ? `+${body}` : body;
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

// "2026-12-30" -> "30 dic 2026". Las fechas civiles no dependen de la zona horaria del navegador.
export function formatDateOnly(date: string): string {
  const [year = "", month = "", day = ""] = date.split("-");
  const label = MONTHS[Number(month) - 1] ?? month;
  return `${Number(day)} ${label} ${year}`;
}

// Fecha y hora en Bogotá para bitácora, propuestas y tokens. "30 dic 2026, 15:04".
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("es-CO", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Bogota",
  });
}

// Día civil de Bogotá (UTC-05:00, sin horario de verano) para un instante ISO.
export function bogotaDay(iso: string): string {
  return new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(0, 10);
}

// Convierte "10,5" o "10.5" a texto decimal. Vacío devuelve null.
export function normalizeDecimalInput(text: string): string | null {
  const cleaned = text.trim().replace(/\s/g, "").replace(",", ".");
  return cleaned === "" ? null : cleaned;
}

// Porcentaje escrito por el usuario ("10,5") a fracción ("0.105000"), que usa la API.
export function percentToFraction(text: string): string {
  const normalized = normalizeDecimalInput(text);
  if (normalized === null) throw new Error("Escribe una tasa");
  return toFixed(div(dec(normalized), dec("100"), 6), 6);
}

// Quita ceros sobrantes: "1000.0000" -> "1000", "0.105000" -> "0.105".
export function trimDecimal(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/0+$/, "").replace(/\.$/, "");
}

// Fracción de la API a porcentaje para mostrar en el formulario: "0.105000" -> "10,5".
export function fractionToPercentInput(fraction: string): string {
  return trimDecimal(toFixed(mul(dec(fraction), dec("100")), 6)).replace(".", ",");
}

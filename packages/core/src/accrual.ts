import { addDays } from "./periods";
import { add, dec, type Dec, mul, MONEY_SCALE, round, sub, toFixed } from "./decimal";

// Rendimiento diario de cajitas y CDT.
// Interés del día = saldo × ((1 + EA)^(1/365) − 1). Es bruto: no descuenta retención diaria.
// Cada día el interés se redondea a centavos y se suma al saldo (interés compuesto).
// La raíz 365 se calcula en enteros (BigInt) con 30 decimales: el dinero nunca pasa por `number`.

const DAYS_PER_YEAR = 365;
const FACTOR_SCALE = 30;
const ONE = 10n ** BigInt(FACTOR_SCALE);
const NEWTON_MAX_STEPS = 100;
const MS_PER_DAY = 86_400_000;

// Producto en punto fijo: (a × b) / 10^30.
function fixedMul(a: bigint, b: bigint): bigint {
  return (a * b) / ONE;
}

// x^k en punto fijo, por cuadrados sucesivos.
function fixedPow(x: bigint, k: number): bigint {
  let result = ONE;
  let base = x;
  let exp = k;
  while (exp > 0) {
    if (exp % 2 === 1) result = fixedMul(result, base);
    base = fixedMul(base, base);
    exp = Math.floor(exp / 2);
  }
  return result;
}

// Factor diario (1 + EA)^(1/365) en punto fijo. Newton sobre x^365 = 1 + EA, partiendo de 1 + EA/365.
function dailyFactor(annualRateEa: string): bigint {
  const rate = dec(annualRateEa);
  if (rate.n < 0n) throw new Error("La tasa no puede ser negativa");

  const target = round(add(dec("1"), rate), FACTOR_SCALE).n;
  const n = BigInt(DAYS_PER_YEAR);
  let x = ONE + (target - ONE) / n;
  for (let step = 0; step < NEWTON_MAX_STEPS; step++) {
    // x_{k+1} = ((n − 1) · x_k + target / x_k^(n − 1)) / n, en punto fijo.
    const next = ((n - 1n) * x + (target * ONE) / fixedPow(x, DAYS_PER_YEAR - 1)) / n;
    if (next === x) break;
    x = next;
  }
  return x;
}

// Tasa diaria equivalente a la E.A., con 30 decimales.
export function dailyRate(annualRateEa: string): Dec {
  return { n: dailyFactor(annualRateEa) - ONE, s: FACTOR_SCALE };
}

// Días civiles entre dos fechas YYYY-MM-DD, ambos extremos incluidos.
export function countDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / MS_PER_DAY) + 1;
}

export interface CompoundResult {
  balance: string;
  interest: string;
}

// Acumula `days` días de interés compuesto sobre el saldo. Cada día redondea su interés a centavos.
export function compoundDays(balance: string, annualRateEa: string, days: number): CompoundResult {
  const daily = dailyRate(annualRateEa);
  const start = round(dec(balance), MONEY_SCALE);
  let current = start;
  for (let day = 0; day < days; day++) {
    current = add(current, round(mul(current, daily), MONEY_SCALE));
  }
  return { balance: toFixed(current, MONEY_SCALE), interest: toFixed(sub(current, start), MONEY_SCALE) };
}

// Saldo proyectado tras `days` días, con el factor diario elevado a la potencia. Para previsiones.
export function projectBalance(balance: string, annualRateEa: string, days: number): string {
  const factor = fixedPow(ONE + dailyRate(annualRateEa).n, days);
  return toFixed(round(mul(dec(balance), { n: factor, s: FACTOR_SCALE }), MONEY_SCALE), MONEY_SCALE);
}

export interface AccrualInput {
  // Saldo propio actual (texto decimal).
  balance: string;
  annualRateEa: string;
  // Último día civil ya acumulado (YYYY-MM-DD). Los días hasta aquí no se vuelven a acumular.
  lastAccruedOn: string;
  // Día civil de Bogotá en que corre el job.
  today: string;
  // CDT: no acumula antes de su inicio ni desde su vencimiento.
  startDate?: string;
  maturityDate?: string;
}

export interface AccrualResult {
  balance: string;
  interest: string;
  // Días de interés acumulados en esta corrida.
  days: number;
  // Nuevo último día acumulado: hoy, si hubo corrida.
  lastAccruedOn: string;
  // True si hoy llegó al vencimiento del CDT.
  matured: boolean;
}

// Convención (inicio, vencimiento]: el día D es el interés ganado entre D-1 y D.
// Se acumulan los días D con lastAccruedOn < D <= min(today, vencimiento) y D > inicio.
// El día del vencimiento sí acumula: un CDT de 90 días acumula exactamente 90 días.
function accrualWindow(input: AccrualInput): { first: string; last: string } {
  let first = addDays(input.lastAccruedOn, 1);
  if (input.startDate !== undefined) {
    const dayAfterStart = addDays(input.startDate, 1);
    if (dayAfterStart > first) first = dayAfterStart;
  }

  let last = input.today;
  if (input.maturityDate !== undefined && input.maturityDate < last) last = input.maturityDate;
  return { first, last };
}

// Rendimiento de una cuenta hasta hoy. Si hoy ya está acumulado, no hace nada.
export function accrue(input: AccrualInput): AccrualResult {
  const matured = input.maturityDate !== undefined && input.today >= input.maturityDate;
  if (input.today <= input.lastAccruedOn) {
    return {
      balance: toFixed(round(dec(input.balance), MONEY_SCALE), MONEY_SCALE),
      interest: toFixed(dec("0"), MONEY_SCALE),
      days: 0,
      lastAccruedOn: input.lastAccruedOn,
      matured,
    };
  }

  const { first, last } = accrualWindow(input);
  const days = first > last ? 0 : countDays(first, last);
  const { balance, interest } = compoundDays(input.balance, input.annualRateEa, days);
  return { balance, interest, days, lastAccruedOn: input.today, matured };
}

export interface YieldWindowInput {
  startDate?: string;
  maturityDate?: string;
}

// Días de interés que una cuenta acumulará entre mañana y el horizonte (incluido), con las mismas reglas de accrue.
export function growthDays(terms: YieldWindowInput, today: string, horizonDays: number): number {
  const accrual: AccrualInput = {
    balance: "0",
    annualRateEa: "0",
    lastAccruedOn: today,
    today: addDays(today, horizonDays),
    ...terms,
  };
  const { first, last } = accrualWindow(accrual);
  return first > last ? 0 : countDays(first, last);
}

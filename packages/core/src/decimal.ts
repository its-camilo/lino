// Decimales exactos con BigInt. Un Dec vale n / 10^s.
// Se usa para dinero y tasas: nunca `number`.

export interface Dec {
  readonly n: bigint;
  readonly s: number;
}

export const MONEY_SCALE = 4;
export const RATE_SCALE = 12;

const DECIMAL_TEXT = /^(-?)(\d+)(?:\.(\d+))?$/;

export function dec(text: string): Dec {
  const match = DECIMAL_TEXT.exec(text);
  if (!match) throw new Error(`Número decimal inválido: "${text}"`);

  const [, sign = "", int = "0", frac = ""] = match;
  const n = BigInt(int + frac);
  return { n: sign === "-" ? -n : n, s: frac.length };
}

function pow10(k: number): bigint {
  return 10n ** BigInt(k);
}

function rescale(a: Dec, scale: number): bigint {
  return a.n * pow10(scale - a.s);
}

export function add(a: Dec, b: Dec): Dec {
  const s = Math.max(a.s, b.s);
  return { n: rescale(a, s) + rescale(b, s), s };
}

export function sub(a: Dec, b: Dec): Dec {
  return add(a, neg(b));
}

export function mul(a: Dec, b: Dec): Dec {
  return { n: a.n * b.n, s: a.s + b.s };
}

export function neg(a: Dec): Dec {
  return { n: -a.n, s: a.s };
}

export function abs(a: Dec): Dec {
  return a.n < 0n ? neg(a) : a;
}

export function isZero(a: Dec): boolean {
  return a.n === 0n;
}

export function cmp(a: Dec, b: Dec): -1 | 0 | 1 {
  const s = Math.max(a.s, b.s);
  const x = rescale(a, s);
  const y = rescale(b, s);
  return x < y ? -1 : x > y ? 1 : 0;
}

// Redondeo half-away-from-zero a `scale` decimales.
export function round(a: Dec, scale: number): Dec {
  if (a.s <= scale) return { n: rescale(a, scale), s: scale };

  const divisor = pow10(a.s - scale);
  let q = a.n / divisor;
  const r = a.n % divisor;
  if (2n * abs1(r) >= divisor) q += a.n < 0n ? -1n : 1n;
  return { n: q, s: scale };
}

function abs1(x: bigint): bigint {
  return x < 0n ? -x : x;
}

// a / b redondeado a `scale` decimales.
export function div(a: Dec, b: Dec, scale: number): Dec {
  if (b.n === 0n) throw new Error("División entre cero");

  // a/b = (a.n * 10^(b.s + scale)) / (b.n * 10^a.s)
  let num = a.n * pow10(b.s + scale);
  let den = b.n * pow10(a.s);
  if (den < 0n) {
    num = -num;
    den = -den;
  }

  let q = num / den;
  const r = num % den;
  if (2n * abs1(r) >= den) q += num < 0n ? -1n : 1n;
  return { n: q, s: scale };
}

// Texto con exactamente `scale` decimales. Sin signo negativo en cero.
export function toFixed(a: Dec, scale: number): string {
  const r = round(a, scale);
  const negative = r.n < 0n;
  const digits = abs1(r.n).toString().padStart(scale + 1, "0");
  const int = digits.slice(0, digits.length - scale);
  const frac = digits.slice(digits.length - scale);
  const body = scale > 0 ? `${int}.${frac}` : int;
  return negative ? `-${body}` : body;
}

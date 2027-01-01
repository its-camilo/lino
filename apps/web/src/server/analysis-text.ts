import type { AttributionComponent, PeriodKey } from "@lino/contracts";
import { abs, add, cmp, dec, type Dec, isZero, MONEY_SCALE, pointsOf, round, toFixed } from "@lino/core";
import { formatMoney, formatNumber, formatPoints } from "@/lib/format";

// Texto y agrupación de la variación. Sin acceso a base de datos: cada función recibe números ya calculados.

// Cuántos componentes nombrados se muestran. Los demás se suman en "otros".
export const MAX_NAMED_COMPONENTS = 5;

export const PERIOD_PHRASES: Record<PeriodKey, string> = {
  "1S": "En los últimos 7 días",
  "1M": "En el último mes",
  MTD: "En lo que va del mes",
  "1A": "En el último año",
  YTD: "En lo que va del año",
  custom: "En el periodo elegido",
};

// Prefijo "+" para los positivos. El cero queda sin signo.
function signed(formatted: string, value: string): string {
  return value.startsWith("-") || isZero(dec(value)) ? formatted : `+${formatted}`;
}

// Un componente a texto: "+1,1 pp por Nu", o en montos si el saldo inicial es cero.
function componentPhrase(component: AttributionComponent, nativeCurrency: string): string {
  const amount =
    component.points !== null
      ? formatPoints(component.points, { signed: true })
      : signed(formatMoney(component.amount, nativeCurrency), component.amount);
  return `${amount} por ${component.label}`;
}

// Enumeración en español: "a, b y c".
function joinSpanish(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

// Agrupa los componentes por tamaño. Los MAX_NAMED_COMPONENTS más grandes quedan con su nombre; el resto,
// y el residuo, se suman en "otros". Así la suma de los componentes siempre es la variación total.
export function groupComponents(
  items: readonly { label: string; amount: string }[],
  residual: string,
  startValue: string,
): AttributionComponent[] {
  const start = dec(startValue);
  const sorted = items
    .filter((item) => !isZero(dec(item.amount)))
    .sort((a, b) => {
      const size = cmp(abs(dec(b.amount)), abs(dec(a.amount)));
      return size !== 0 ? size : a.label.localeCompare(b.label, "es");
    });

  const named: AttributionComponent[] = sorted
    .slice(0, MAX_NAMED_COMPONENTS)
    .map((item) => ({ label: item.label, amount: item.amount, points: pointsOf(dec(item.amount), start) }));

  let rest: Dec = dec(residual);
  for (const item of sorted.slice(MAX_NAMED_COMPONENTS)) rest = add(rest, dec(item.amount));
  if (!isZero(rest)) {
    const amount = toFixed(round(rest, MONEY_SCALE), MONEY_SCALE);
    named.push({ label: "otros", amount, points: pointsOf(rest, start) });
  }
  return named;
}

export interface VariationTextInput {
  period: PeriodKey;
  change: string;
  changePct: string | null;
  nativeCurrency: string;
  components: readonly AttributionComponent[];
}

// Frase determinística de la variación. Los números salen de la atribución; no los cambia ninguna IA.
// Ejemplo: "En el último mes el total varió +3,2 % (+$ 1.240.000). De eso: +1,1 pp por Nu, …"
export function buildVariationText(input: VariationTextInput): string {
  const phrase = PERIOD_PHRASES[input.period];
  const money = signed(formatMoney(input.change, input.nativeCurrency), input.change);

  if (isZero(dec(input.change))) return `${phrase} el total no varió.`;

  const variation =
    input.changePct !== null
      ? `${signed(`${formatNumber(input.changePct, 1)} %`, input.changePct)} (${money})`
      : money;
  const headline = `${phrase} el total varió ${variation}.`;

  // Los componentes que se redondean a cero no aportan nada al texto.
  const visible = input.components.filter((component) => !isRoundedZero(component));
  if (visible.length === 0) return headline;
  const parts = visible.map((component) => componentPhrase(component, input.nativeCurrency));
  return `${headline} De eso: ${joinSpanish(parts)}.`;
}

// Un componente que se muestra como cero en el texto (0,0 pp, o $ 0 cuando no hay puntos).
function isRoundedZero(component: AttributionComponent): boolean {
  if (component.points !== null) return formatNumber(component.points, 1).replace("-", "") === "0,0";
  return isZero(round(dec(component.amount), 0));
}

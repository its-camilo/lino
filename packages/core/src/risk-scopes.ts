import { add, type Dec, dec, MONEY_SCALE, neg, sub, toFixed } from "./decimal";
import type { PerformancePoint } from "./performance";

// Series de patrimonio y flujos para los indicadores de riesgo. Todo en moneda nativa.
// Flujo de un día = aportes y retiros externos, más el efecto de cuentas que aparecen o desaparecen.

// Una cuenta en un día con snapshot (o en vivo). `subtree` es su valor con hijos y deudas.
export interface NodeDay {
  // Valor propio neto de la cuenta. Negativo en pasivos.
  own: Dec;
  subtree: Dec;
  // Flujos externos e internos del día, sumados desde el día anterior.
  external: Dec;
  internal: Dec;
}

export interface DayState {
  date: string;
  nativeCurrency: string;
  // Patrimonio neto del día.
  netWorth: Dec;
  // Flujo externo neto del día de todas las cuentas, incluidas las archivadas.
  netExternal: Dec;
  // Cuentas con fila ese día. Una cuenta ausente no existía o estaba archivada.
  nodes: ReadonlyMap<string, NodeDay>;
}

// Corta la serie antes del último cambio de moneda nativa. El primer día de la moneda actual queda como base.
// Los saldos de dos monedas no se pueden restar entre sí.
export function sameCurrencyTail(days: readonly DayState[]): DayState[] {
  const last = days[days.length - 1];
  if (!last) return [];
  let start = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i]!.nativeCurrency !== last.nativeCurrency) {
      start = i + 1;
      break;
    }
  }
  return days.slice(start);
}

// Ajuste por aparición o desaparición de una cuenta entre dos días. Null si la cuenta sigue o no existe.
// Aparece: su valor propio menos los flujos que ya se registraron ese día (no hay doble conteo).
// Desaparece (archivada): todo su valor sale como retiro.
function presenceAdjustment(before: DayState, after: DayState, id: string): Dec | null {
  const prev = before.nodes.get(id);
  const now = after.nodes.get(id);
  if (!prev && now) return sub(now.own, add(now.external, now.internal));
  if (prev && !now) return neg(prev.own);
  return null;
}

function presenceIds(before: DayState, after: DayState): Set<string> {
  return new Set([...before.nodes.keys(), ...after.nodes.keys()]);
}

function asPoint(day: DayState, flow: Dec): PerformancePoint {
  return { date: day.date, netWorth: toFixed(day.netWorth, MONEY_SCALE), netExternalFlow: toFixed(flow, MONEY_SCALE) };
}

// Serie del patrimonio total: el neto de cada día y su flujo externo, más el efecto de cuentas que aparecen o desaparecen.
export function totalPoints(days: readonly DayState[]): PerformancePoint[] {
  return days.map((day, t) => {
    if (t === 0) return asPoint(day, dec("0"));
    const before = days[t - 1]!;
    let flow = day.netExternal;
    for (const id of presenceIds(before, day)) {
      const adjustment = presenceAdjustment(before, day, id);
      if (adjustment !== null) flow = add(flow, adjustment);
    }
    return asPoint(day, flow);
  });
}

// Serie de un subárbol. `members` son las cuentas del subárbol, incluida la raíz.
// Los movimientos entre cuentas del subárbol suman cero y no cuentan como flujo.
export function subtreePoints(days: readonly DayState[], rootId: string, members: ReadonlySet<string>): PerformancePoint[] {
  const value = (day: DayState): Dec => day.nodes.get(rootId)?.subtree ?? dec("0");
  return days.map((day, t) => {
    if (t === 0) return { date: day.date, netWorth: toFixed(value(day), MONEY_SCALE), netExternalFlow: "0.0000" };
    const before = days[t - 1]!;
    let flow = dec("0");
    for (const id of members) {
      const now = day.nodes.get(id);
      if (now) flow = add(flow, add(now.external, now.internal));
      const adjustment = presenceAdjustment(before, day, id);
      if (adjustment !== null) flow = add(flow, adjustment);
    }
    return { date: day.date, netWorth: toFixed(value(day), MONEY_SCALE), netExternalFlow: toFixed(flow, MONEY_SCALE) };
  });
}

// Cuentas del subárbol de `rootId` (incluida la raíz). parentById asigna a cada cuenta su padre o null.
export function subtreeMembers(rootId: string, parentById: ReadonlyMap<string, string | null>): Set<string> {
  const members = new Set<string>();
  for (const id of parentById.keys()) {
    let cursor: string | null | undefined = id;
    const seen = new Set<string>();
    while (cursor !== null && cursor !== undefined && !seen.has(cursor)) {
      if (cursor === rootId) {
        members.add(id);
        break;
      }
      seen.add(cursor);
      cursor = parentById.get(cursor);
    }
  }
  return members;
}

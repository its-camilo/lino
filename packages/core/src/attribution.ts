import { abs, add, dec, div, type Dec, isZero, MONEY_SCALE, mul, round, sub, toFixed } from "./decimal";

// Atribución de la variación del patrimonio neto por nodo del árbol (spec 6.4).
// Todo es decimal exacto. Los montos van en moneda nativa con MONEY_SCALE decimales.
//
// Para cada nodo i, con V su valor propio en moneda de la cuenta (pasivos en negativo), FX su tasa a
// moneda nativa, F sus flujos externos e I sus transferencias internas del periodo:
//   R = (V_T − V_0 − F − I) · FX_0     rendimiento
//   N = I · FX_0                        transferencias internas
//   E = F · FX_0                        flujos externos
//   X = V_T · (FX_T − FX_0)             efecto cambiario
// Con eso, R + N + E + X = (V_T · FX_T − V_0 · FX_0) por nodo, sin residuo.

export interface AttributionNodeInput {
  id: string;
  parentId: string | null;
  name: string;
  // Valor propio en moneda de la cuenta. Cero si el nodo no existía en esa fecha.
  value0: string;
  valueT: string;
  // Tasa a moneda nativa en cada fecha.
  fx0: string;
  fxT: string;
  // Flujos externos e internos del periodo, en moneda de la cuenta. Días posteriores a 0 hasta T.
  external: string;
  internal: string;
}

export interface AttributionRow {
  id: string;
  name: string;
  // Rendimiento propio (R) y transferencias internas netas (N).
  performance: string;
  transfers: string;
  // Aporte propio del nodo: R + N. Los hijos van debajo y se suman por separado, sin doble conteo.
  amount: string;
  // Aporte del subárbol: el propio más el de todos los descendientes. Solo informativo, no se suma.
  subtreeAmount: string;
  // Puntos porcentuales sobre el saldo inicial total. Null si el saldo inicial es cero.
  points: string | null;
  children: AttributionRow[];
}

export interface AttributionResult {
  startValue: string;
  endValue: string;
  // endValue − startValue.
  change: string;
  rows: AttributionRow[];
  // Suma de los flujos externos (E) de todos los nodos.
  external: string;
  // Suma del efecto cambiario (X) de todos los nodos.
  fxEffect: string;
  // change − Σ aportes − external − fxEffect. Explica redondeos y cualquier diferencia de valoración.
  residual: string;
}

interface NodeAmounts {
  performance: Dec;
  transfers: Dec;
  external: Dec;
  fxEffect: Dec;
}

// Descompone cada nodo y arma el árbol. Un nodo cuyo padre no está en la lista queda como raíz.
export function attributeNodes(
  nodes: readonly AttributionNodeInput[],
  totals: { startValue: string; endValue: string },
): AttributionResult {
  const start = dec(totals.startValue);
  const end = dec(totals.endValue);
  const ids = new Set(nodes.map((node) => node.id));

  const amountsById = new Map<string, NodeAmounts>();
  const rowById = new Map<string, AttributionRow>();
  let sumAmounts: Dec = dec("0");
  let sumExternal: Dec = dec("0");
  let sumFx: Dec = dec("0");

  for (const node of nodes) {
    const amounts = amountsOf(node);
    amountsById.set(node.id, amounts);
    const amount = add(amounts.performance, amounts.transfers);
    sumAmounts = add(sumAmounts, amount);
    sumExternal = add(sumExternal, amounts.external);
    sumFx = add(sumFx, amounts.fxEffect);

    rowById.set(node.id, {
      id: node.id,
      name: node.name,
      performance: toFixed(amounts.performance, MONEY_SCALE),
      transfers: toFixed(amounts.transfers, MONEY_SCALE),
      amount: toFixed(amount, MONEY_SCALE),
      subtreeAmount: toFixed(amount, MONEY_SCALE),
      points: pointsOf(amount, start),
      children: [],
    });
  }

  const roots: AttributionRow[] = [];
  for (const node of nodes) {
    const row = rowById.get(node.id)!;
    const parent = node.parentId !== null && ids.has(node.parentId) ? rowById.get(node.parentId) : undefined;
    if (parent) parent.children.push(row);
    else roots.push(row);
  }

  for (const row of roots) accumulateSubtree(row);

  const change = round(sub(end, start), MONEY_SCALE);
  const residual = sub(sub(sub(change, sumAmounts), sumExternal), sumFx);

  return {
    startValue: toFixed(start, MONEY_SCALE),
    endValue: toFixed(end, MONEY_SCALE),
    change: toFixed(change, MONEY_SCALE),
    rows: roots,
    external: toFixed(round(sumExternal, MONEY_SCALE), MONEY_SCALE),
    fxEffect: toFixed(round(sumFx, MONEY_SCALE), MONEY_SCALE),
    residual: toFixed(round(residual, MONEY_SCALE), MONEY_SCALE),
  };
}

// Suma el aporte propio de los descendientes en subtreeAmount. Devuelve el subtotal del nodo.
function accumulateSubtree(row: AttributionRow): Dec {
  let total = dec(row.amount);
  for (const child of row.children) total = add(total, accumulateSubtree(child));
  row.subtreeAmount = toFixed(total, MONEY_SCALE);
  return total;
}

function amountsOf(node: AttributionNodeInput): NodeAmounts {
  const v0 = dec(node.value0);
  const vT = dec(node.valueT);
  const fx0 = dec(node.fx0);
  const fxT = dec(node.fxT);
  const flow = dec(node.external);
  const internal = dec(node.internal);

  const performance = round(mul(sub(sub(sub(vT, v0), flow), internal), fx0), MONEY_SCALE);
  const transfers = round(mul(internal, fx0), MONEY_SCALE);
  const external = round(mul(flow, fx0), MONEY_SCALE);
  const fxEffect = round(mul(vT, sub(fxT, fx0)), MONEY_SCALE);
  return { performance, transfers, external, fxEffect };
}

// Puntos porcentuales: aporte / |saldo inicial| × 100, con 2 decimales. Null si el saldo inicial es cero.
export function pointsOf(amount: Dec, startValue: Dec): string | null {
  if (isZero(startValue)) return null;
  return toFixed(round(mul(div(amount, abs(startValue), 8), dec("100")), 2), 2);
}

// Posición de un activo dentro de un nodo. Valores en moneda de la cuenta.
export interface AssetPositionInput {
  symbol: string;
  quantity0: string;
  value0: string;
  quantityT: string;
  valueT: string;
}

export interface AssetPart {
  label: string;
  // Parte del aporte del nodo (R + N) que corresponde a este activo o al efectivo.
  amount: string;
  // Efecto cantidad y efecto precio del activo. Null para el efectivo.
  quantityEffect: string | null;
  priceEffect: string | null;
}

export const CASH_LABEL = "Efectivo y otros movimientos del nodo";

// Reparte el aporte de un nodo (su fila de attributeNodes) entre sus activos y su efectivo.
// Activo: su cambio de valor a moneda nativa con la tasa inicial. Efectivo: el resto, para que las partes
// sumen exactamente la fila del nodo. Separa cantidad y precio: precio de inicio = valor / cantidad.
// Si el activo no existía al inicio, todo su valor cuenta como efecto cantidad.
export function splitNodeAssets(
  node: Pick<AttributionNodeInput, "fx0">,
  nodeAmount: string,
  positions: readonly AssetPositionInput[],
): AssetPart[] {
  const fx0 = dec(node.fx0);
  const parts: AssetPart[] = [];
  let assetsTotal: Dec = dec("0");

  for (const position of positions) {
    const q0 = dec(position.quantity0);
    const qT = dec(position.quantityT);
    const v0 = dec(position.value0);
    const vT = dec(position.valueT);

    const amount = round(mul(sub(vT, v0), fx0), MONEY_SCALE);
    assetsTotal = add(assetsTotal, amount);

    const price0 = priceAt(q0, v0, qT, vT);
    const quantityEffect = round(mul(mul(sub(qT, q0), price0), fx0), MONEY_SCALE);
    const priceEffect = sub(amount, quantityEffect);

    parts.push({
      label: position.symbol,
      amount: toFixed(amount, MONEY_SCALE),
      quantityEffect: toFixed(quantityEffect, MONEY_SCALE),
      priceEffect: toFixed(priceEffect, MONEY_SCALE),
    });
  }

  const cash = sub(dec(nodeAmount), assetsTotal);
  parts.push({
    label: CASH_LABEL,
    amount: toFixed(round(cash, MONEY_SCALE), MONEY_SCALE),
    quantityEffect: null,
    priceEffect: null,
  });
  return parts;
}

// Precio por unidad al inicio. Sin cantidad inicial usa el precio final; sin ninguna, cero.
function priceAt(q0: Dec, v0: Dec, qT: Dec, vT: Dec): Dec {
  if (!isZero(q0)) return div(v0, q0, 10);
  if (!isZero(qT)) return div(vT, qT, 10);
  return dec("0");
}

import { describe, expect, it } from "vitest";
import {
  CASH_LABEL,
  type AttributionNodeInput,
  type AttributionRow,
  attributeNodes,
  splitNodeAssets,
} from "../attribution";

// Nodo en COP con tasa 1 en ambas fechas. Los casos con otra tasa la ponen explícita.
function node(partial: Partial<AttributionNodeInput> & Pick<AttributionNodeInput, "id">): AttributionNodeInput {
  return {
    parentId: null,
    name: partial.id,
    value0: "0",
    valueT: "0",
    fx0: "1",
    fxT: "1",
    external: "0",
    internal: "0",
    ...partial,
  };
}

function findOrUndefined(rows: readonly AttributionRow[], id: string): AttributionRow | undefined {
  for (const row of rows) {
    if (row.id === id) return row;
    const inside = findOrUndefined(row.children, id);
    if (inside) return inside;
  }
  return undefined;
}

function find(rows: readonly AttributionRow[], id: string): AttributionRow {
  const row = findOrUndefined(rows, id);
  if (!row) throw new Error(`Falta la fila ${id}`);
  return row;
}

// Suma de todos los aportes propios del árbol.
function sumOwn(rows: readonly AttributionRow[]): number {
  return rows.reduce((total, row) => total + Number(row.amount) + sumOwn(row.children), 0);
}

// Comprueba el cierre: aportes + flujos externos + efecto cambiario + residuo = Δ total.
function expectClosed(result: ReturnType<typeof attributeNodes>) {
  const parts = sumOwn(result.rows) + Number(result.external) + Number(result.fxEffect) + Number(result.residual);
  expect(parts).toBeCloseTo(Number(result.change), 4);
}

describe("atribución por nodo", () => {
  it("un ingreso externo es un aporte externo, no rendimiento", () => {
    // Sueldo de 200.000 que entra a Nu. Sin rendimiento, el aporte propio queda en cero.
    const result = attributeNodes(
      [node({ id: "nu", value0: "1000000", valueT: "1200000", external: "200000" })],
      { startValue: "1000000", endValue: "1200000" },
    );
    const nu = find(result.rows, "nu");
    expect(nu.performance).toBe("0.0000");
    expect(nu.amount).toBe("0.0000");
    expect(result.external).toBe("200000.0000");
    expect(result.residual).toBe("0.0000");
    expectClosed(result);
  });

  it("un gasto es un retiro externo negativo", () => {
    // Gasto de 150.000 desde Nu. Δ = −150.000, todo externo.
    const result = attributeNodes(
      [node({ id: "nu", value0: "1000000", valueT: "850000", external: "-150000" })],
      { startValue: "1000000", endValue: "850000" },
    );
    expect(result.change).toBe("-150000.0000");
    expect(result.external).toBe("-150000.0000");
    expect(find(result.rows, "nu").amount).toBe("0.0000");
    expectClosed(result);
  });

  it("el rendimiento sin flujos es el cambio del saldo, con puntos sobre el saldo inicial", () => {
    // 1.000.000 → 1.050.000 sin movimientos: R = 50.000 = 5 pp de un total inicial de 1.000.000.
    const result = attributeNodes(
      [node({ id: "nu", value0: "1000000", valueT: "1050000" })],
      { startValue: "1000000", endValue: "1050000" },
    );
    const nu = find(result.rows, "nu");
    expect(nu.performance).toBe("50000.0000");
    expect(nu.points).toBe("5.00");
    expect(result.residual).toBe("0.0000");
    expectClosed(result);
  });

  it("transferencia interna Nu → cajita: los aportes propios suman cero y la cajita muestra su subárbol", () => {
    // Nu pasa 300.000 a una cajita que no existía. El total no cambia.
    const result = attributeNodes(
      [
        node({ id: "nu", value0: "1000000", valueT: "700000", internal: "-300000" }),
        node({ id: "cajita", parentId: "nu", value0: "0", valueT: "300000", internal: "300000" }),
      ],
      { startValue: "1000000", endValue: "1000000" },
    );
    expect(find(result.rows, "nu").amount).toBe("-300000.0000");
    expect(find(result.rows, "cajita").amount).toBe("300000.0000");
    expect(find(result.rows, "nu").subtreeAmount).toBe("0.0000");
    expect(result.change).toBe("0.0000");
    expect(result.residual).toBe("0.0000");
    expectClosed(result);
  });

  it("un CDT que vence y pasa a la cajita padre por transferencia interna", () => {
    // CDT de 1.000.000 dentro de la cajita. Vence con 50.000 de intereses y el total (1.050.000) se
    // transfiere a la cajita. La cajita sube 1.050.000 por transferencia y su subárbol muestra solo
    // los 50.000 de interés.
    const result = attributeNodes(
      [
        node({ id: "cajita", value0: "500000", valueT: "1550000", internal: "1050000" }),
        node({ id: "cdt", parentId: "cajita", value0: "1000000", valueT: "0", internal: "-1050000" }),
      ],
      { startValue: "1500000", endValue: "1550000" },
    );
    const cdt = find(result.rows, "cdt");
    const cajita = find(result.rows, "cajita");
    expect(cdt.performance).toBe("50000.0000");
    expect(cdt.transfers).toBe("-1050000.0000");
    expect(cajita.performance).toBe("0.0000");
    expect(cajita.amount).toBe("1050000.0000");
    // Subárbol de la cajita: 1.050.000 propios + (−1.000.000) del CDT = 50.000 de interés.
    expect(cajita.subtreeAmount).toBe("50000.0000");
    expect(result.change).toBe("50000.0000");
    expect(sumOwn(result.rows)).toBe(50000);
    expectClosed(result);
  });

  it("efecto cambiario en una cuenta en USD: X = V_T·(FX_T − FX_0) y el rendimiento en USD queda en cero", () => {
    // 100 USD con tasa 4.000 al inicio y 4.100 al final. Sin movimientos ni rendimiento en USD.
    const result = attributeNodes(
      [node({ id: "usd", value0: "100", valueT: "100", fx0: "4000", fxT: "4100" })],
      { startValue: "400000", endValue: "410000" },
    );
    expect(result.fxEffect).toBe("10000.0000");
    expect(find(result.rows, "usd").amount).toBe("0.0000");
    expect(result.change).toBe("10000.0000");
    expect(result.residual).toBe("0.0000");
    expectClosed(result);
  });

  it("caída de valor en un nodo genera un aporte negativo y su porcentaje", () => {
    // Un portafolio baja de 400.000 a 300.000 sin flujos: −100.000 sobre un total inicial de 1.000.000.
    const result = attributeNodes(
      [
        node({ id: "portafolio", value0: "400000", valueT: "300000" }),
        node({ id: "nu", value0: "600000", valueT: "600000" }),
      ],
      { startValue: "1000000", endValue: "900000" },
    );
    expect(find(result.rows, "portafolio").amount).toBe("-100000.0000");
    expect(find(result.rows, "portafolio").points).toBe("-10.00");
    expectClosed(result);
  });

  it("nodo nuevo a mitad de periodo: su saldo inicial es cero y su aporte inicial es su flujo externo", () => {
    // La cuenta se abre con 300.000 de ingreso. Todo el saldo es aporte externo.
    const result = attributeNodes(
      [
        node({ id: "nu", value0: "1000000", valueT: "1000000" }),
        node({ id: "nueva", value0: "0", valueT: "300000", external: "300000" }),
      ],
      { startValue: "1000000", endValue: "1300000" },
    );
    expect(find(result.rows, "nueva").amount).toBe("0.0000");
    expect(result.external).toBe("300000.0000");
    expect(result.change).toBe("300000.0000");
    expectClosed(result);
  });

  it("saldo inicial cero: no hay puntos porcentuales, solo montos", () => {
    const result = attributeNodes(
      [node({ id: "nu", value0: "0", valueT: "120000", external: "100000", fx0: "1" })],
      { startValue: "0", endValue: "120000" },
    );
    const nu = find(result.rows, "nu");
    expect(nu.points).toBeNull();
    expect(nu.amount).toBe("20000.0000");
    expect(result.external).toBe("100000.0000");
    expectClosed(result);
  });

  it("transferencia sin contraparte dentro del árbol queda en el aporte del nodo y el cierre sigue exacto", () => {
    // Nu envía 100.000 a una cuenta que no está en Lino. Es una salida real del patrimonio, así que el
    // aporte de Nu es −100.000 y el residuo es cero.
    const result = attributeNodes(
      [node({ id: "nu", value0: "1000000", valueT: "900000", internal: "-100000" })],
      { startValue: "1000000", endValue: "900000" },
    );
    expect(find(result.rows, "nu").transfers).toBe("-100000.0000");
    expect(find(result.rows, "nu").performance).toBe("0.0000");
    expect(result.residual).toBe("0.0000");
    expectClosed(result);
  });

  it("residuo explícito cuando los totales no coinciden con la suma de nodos", () => {
    // El total del patrimonio sube 5.000 que ningún nodo registra (p. ej. una valoración no capturada).
    const result = attributeNodes(
      [node({ id: "nu", value0: "1000000", valueT: "1000000" })],
      { startValue: "1000000", endValue: "1005000" },
    );
    expect(result.change).toBe("5000.0000");
    expect(result.residual).toBe("5000.0000");
    expectClosed(result);
  });

  it("los hijos cuentan una sola vez en el total aunque aparezcan bajo su padre", () => {
    const result = attributeNodes(
      [
        node({ id: "banco", value0: "1000000", valueT: "1100000" }),
        node({ id: "cdt", parentId: "banco", value0: "500000", valueT: "550000" }),
      ],
      { startValue: "1500000", endValue: "1650000" },
    );
    expect(find(result.rows, "banco").amount).toBe("100000.0000");
    expect(find(result.rows, "cdt").amount).toBe("50000.0000");
    expect(find(result.rows, "banco").subtreeAmount).toBe("150000.0000");
    expect(result.rows).toHaveLength(1);
    expectClosed(result);
  });

  it("un padre que no está en la lista deja al hijo como raíz", () => {
    const result = attributeNodes(
      [node({ id: "cdt", parentId: "archivada", value0: "100", valueT: "110" })],
      { startValue: "100", endValue: "110" },
    );
    expect(result.rows.map((row) => row.id)).toEqual(["cdt"]);
    expectClosed(result);
  });

  it("un pasivo en negativo resta y el cierre se mantiene", () => {
    // Tarjeta con deuda que baja de 200.000 a 150.000 con un pago de 50.000 desde Nu (externo).
    const result = attributeNodes(
      [
        node({ id: "nu", value0: "1000000", valueT: "950000", external: "-50000" }),
        node({ id: "tarjeta", value0: "-200000", valueT: "-150000", external: "50000" }),
      ],
      { startValue: "800000", endValue: "800000" },
    );
    expect(find(result.rows, "tarjeta").amount).toBe("0.0000");
    expect(result.external).toBe("0.0000");
    expectClosed(result);
  });
});

describe("reparto por activo", () => {
  it("el efecto precio sin cambio de cantidad queda completo en precio", () => {
    // Nodo USD con 10 AAPL a 80 (800 USD) y 200 USD de efectivo. Al final, AAPL vale 1.000 y el efectivo sigue.
    // Cambio del activo: +200 USD a tasa 4.000 = 800.000.
    const parts = splitNodeAssets(
      { fx0: "4000" },
      "800000.0000",
      [{ symbol: "AAPL", quantity0: "10", value0: "800", quantityT: "10", valueT: "1000" }],
    );
    const aapl = parts.find((part) => part.label === "AAPL")!;
    expect(aapl.amount).toBe("800000.0000");
    expect(aapl.quantityEffect).toBe("0.0000");
    expect(aapl.priceEffect).toBe("800000.0000");
    expect(parts.find((part) => part.label === CASH_LABEL)!.amount).toBe("0.0000");
  });

  it("separa el efecto cantidad del efecto precio", () => {
    // 10 → 12 AAPL, precio 80 → 100. Valor 800 → 1.200 (+400 USD). Efectivo sin cambio de 200 → 200.
    // Cantidad: (12 − 10) · 80 · 4000 = 640.000. Precio: 12 · (100 − 80) · 4000 = 960.000.
    const parts = splitNodeAssets(
      { fx0: "4000" },
      "1600000.0000",
      [{ symbol: "AAPL", quantity0: "10", value0: "800", quantityT: "12", valueT: "1200" }],
    );
    const aapl = parts.find((part) => part.label === "AAPL")!;
    expect(aapl.quantityEffect).toBe("640000.0000");
    expect(aapl.priceEffect).toBe("960000.0000");
    expect(aapl.amount).toBe("1600000.0000");
    const cash = parts.find((part) => part.label === CASH_LABEL)!;
    expect(cash.amount).toBe("0.0000");
    expect(cash.quantityEffect).toBeNull();
  });

  it("un activo nuevo a mitad de periodo cuenta todo como efecto cantidad", () => {
    // ETF comprado con efectivo: entra con 5 cuotas por 500 USD. El efectivo baja 500 USD.
    const parts = splitNodeAssets(
      { fx0: "1" },
      "0.0000",
      [{ symbol: "ETF", quantity0: "0", value0: "0", quantityT: "5", valueT: "500" }],
    );
    const etf = parts.find((part) => part.label === "ETF")!;
    expect(etf.quantityEffect).toBe("500.0000");
    expect(etf.priceEffect).toBe("0.0000");
    // La fila del nodo es 0: el efectivo absorbe la diferencia (−500).
    expect(parts.find((part) => part.label === CASH_LABEL)!.amount).toBe("-500.0000");
  });

  it("las partes siempre suman la fila del nodo", () => {
    const parts = splitNodeAssets(
      { fx0: "3.5" },
      "1234.5678",
      [
        { symbol: "BTC", quantity0: "0.1", value0: "1000", quantityT: "0.12", valueT: "1300" },
        { symbol: "ETH", quantity0: "2", value0: "500", quantityT: "1", valueT: "400" },
      ],
    );
    const sum = parts.reduce((total, part) => total + Number(part.amount), 0);
    expect(sum).toBeCloseTo(1234.5678, 4);
  });
});

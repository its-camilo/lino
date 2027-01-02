import { describe, expect, it } from "vitest";
import {
  type DayState,
  dec,
  type NodeDay,
  sameCurrencyTail,
  subtreeMembers,
  subtreePoints,
  totalPoints,
} from "../index";

// Un día de la serie. Los flujos de cada cuenta son del día; `net` es el flujo externo neto de todas.
function node(own: string, options: { subtree?: string; external?: string; internal?: string } = {}): NodeDay {
  return {
    own: dec(own),
    subtree: dec(options.subtree ?? own),
    external: dec(options.external ?? "0"),
    internal: dec(options.internal ?? "0"),
  };
}

function day(index: number, netWorth: string, nodes: Record<string, NodeDay>, netExternal = "0", currency = "COP"): DayState {
  return {
    date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10),
    nativeCurrency: currency,
    netWorth: dec(netWorth),
    netExternal: dec(netExternal),
    nodes: new Map(Object.entries(nodes)),
  };
}

describe("totalPoints: aparición y desaparición de cuentas", () => {
  it("una cuenta que aparece con saldo inicial cuenta como aporte: la variación no es ganancia", () => {
    // Día 2: la cuenta B (50) aparece sin movimientos. Patrimonio 100 → 150, aporte 50, retorno 0.
    const points = totalPoints([
      day(0, "100", { A: node("100") }),
      day(1, "150", { A: node("100"), B: node("50") }),
    ]);
    expect(points[1]).toEqual({ date: "2027-01-02", netWorth: "150.0000", netExternalFlow: "50.0000" });
  });

  it("si la cuenta que aparece tiene el depósito del mismo día, el flujo no se cuenta dos veces", () => {
    // B aparece con 50 y el depósito de 50 ya está en el flujo externo del día. Flujo total: 50, no 100.
    const points = totalPoints([
      day(0, "100", { A: node("100") }),
      day(1, "150", { A: node("100"), B: node("50", { external: "50" }) }, "50"),
    ]);
    expect(points[1]?.netExternalFlow).toBe("50.0000");
  });

  it("una transferencia hacia una cuenta nueva no cambia el patrimonio ni aparece como aporte", () => {
    // A pasa 50 a B, que aparece. Patrimonio 100 → 100. Flujo externo 0: la transferencia es interna.
    const points = totalPoints([
      day(0, "100", { A: node("100") }),
      day(1, "100", { A: node("50", { internal: "-50" }), B: node("50", { internal: "50" }) }),
    ]);
    expect(points[1]?.netExternalFlow).toBe("0.0000");
  });

  it("una cuenta archivada sale como retiro de todo su saldo", () => {
    // C tenía 30 y desaparece. Patrimonio 100 → 70. Retiro 30, retorno 0.
    const points = totalPoints([
      day(0, "100", { A: node("70"), C: node("30") }),
      day(1, "70", { A: node("70") }),
    ]);
    expect(points[1]?.netExternalFlow).toBe("-30.0000");
  });

  it("sin cambios de cuentas, el flujo es el externo neto del día", () => {
    const points = totalPoints([
      day(0, "100", { A: node("100") }),
      day(1, "120", { A: node("120", { external: "20" }) }, "20"),
    ]);
    expect(points[1]?.netExternalFlow).toBe("20.0000");
  });
});

describe("subtreePoints: valor y flujos de un subárbol", () => {
  // R es la raíz, A y B son hijas de R. X es otra cuenta, fuera del subárbol de R.
  const parents = new Map<string, string | null>([
    ["R", null],
    ["A", "R"],
    ["B", "R"],
    ["X", null],
  ]);

  it("las cuentas del subárbol incluyen a la raíz y a sus descendientes, no a las hermanas", () => {
    expect([...subtreeMembers("R", parents)].sort()).toEqual(["A", "B", "R"]);
    expect([...subtreeMembers("A", parents)]).toEqual(["A"]);
    expect([...subtreeMembers("X", parents)]).toEqual(["X"]);
  });

  it("una transferencia entre dos cuentas del subárbol se cancela", () => {
    // A pasa 50 a B. El subárbol de R sigue en 100 y no tiene flujo.
    const days = [
      day(0, "100", { R: node("0", { subtree: "100" }), A: node("100"), B: node("0") }),
      day(1, "100", {
        R: node("0", { subtree: "100" }),
        A: node("50", { internal: "-50" }),
        B: node("50", { internal: "50" }),
      }),
    ];
    const points = subtreePoints(days, "R", new Set(["R", "A", "B"]));
    expect(points[1]).toEqual({ date: "2027-01-02", netWorth: "100.0000", netExternalFlow: "0.0000" });
  });

  it("para una cuenta sola, la transferencia hacia afuera es un retiro", () => {
    // A pasa 50 a B, que está fuera de la cuenta A. Para A, 100 → 50 con retiro de 50: retorno 0.
    const days = [
      day(0, "100", { A: node("100") }),
      day(1, "50", { A: node("50", { internal: "-50" }) }),
    ];
    const points = subtreePoints(days, "A", new Set(["A"]));
    expect(points[1]).toEqual({ date: "2027-01-02", netWorth: "50.0000", netExternalFlow: "-50.0000" });
  });

  it("una hija que aparece dentro del subárbol cuenta como aporte del subárbol", () => {
    const days = [
      day(0, "100", { R: node("0", { subtree: "100" }), A: node("100") }),
      day(1, "150", { R: node("0", { subtree: "150" }), A: node("100"), B: node("50") }),
    ];
    const points = subtreePoints(days, "R", new Set(["R", "A", "B"]));
    expect(points[1]?.netExternalFlow).toBe("50.0000");
  });

  it("sin la raíz en el día inicial, el valor inicial es cero y el primer retorno no existe", () => {
    const days = [day(0, "0", {}), day(1, "100", { R: node("0", { subtree: "100" }) })];
    const points = subtreePoints(days, "R", new Set(["R"]));
    expect(points[0]?.netWorth).toBe("0.0000");
    expect(points[1]?.netWorth).toBe("100.0000");
  });
});

describe("sameCurrencyTail: cambio de moneda nativa", () => {
  it("corta antes del último cambio de moneda: el primer día nuevo queda como base", () => {
    const days = [day(0, "100", {}, "0", "COP"), day(1, "0.02", {}, "0", "USD"), day(2, "0.03", {}, "0", "USD")];
    expect(sameCurrencyTail(days).map((item) => item.date)).toEqual(["2027-01-02", "2027-01-03"]);
  });

  it("sin cambios conserva toda la serie y sin días devuelve vacío", () => {
    expect(sameCurrencyTail([day(0, "1", {}), day(1, "2", {})])).toHaveLength(2);
    expect(sameCurrencyTail([])).toEqual([]);
  });
});

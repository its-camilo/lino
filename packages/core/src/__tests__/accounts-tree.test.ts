import { describe, expect, it } from "vitest";
import {
  type AccountRecord,
  buildAccountTree,
  wouldCreateCycle,
} from "../accounts-tree";
import { FxRateNotFoundError, type FxRateLookup } from "../fx";

// Cuenta con valores por defecto. Cada test cambia solo lo que necesita.
function acc(overrides: Partial<AccountRecord> & Pick<AccountRecord, "id">): AccountRecord {
  return {
    parentId: null,
    name: overrides.id,
    kind: "bank",
    currency: "COP",
    ownBalance: "0",
    isLiability: false,
    creditLimit: null,
    currentDebt: null,
    ...overrides,
  };
}

const USD_COP: FxRateLookup[] = [{ baseCurrency: "USD", quoteCurrency: "COP", rate: "4000.000000" }];

describe("wouldCreateCycle", () => {
  const tree = [
    { id: "nu", parentId: null },
    { id: "cajita", parentId: "nu" },
    { id: "cdt", parentId: "cajita" },
    { id: "ibkr", parentId: null },
  ];

  it("rechaza ser padre de sí misma", () => {
    expect(wouldCreateCycle(tree, "nu", "nu")).toBe(true);
  });

  it("rechaza mover una raíz debajo de su descendiente", () => {
    expect(wouldCreateCycle(tree, "nu", "cajita")).toBe(true);
    expect(wouldCreateCycle(tree, "nu", "cdt")).toBe(true);
  });

  it("permite mover un nodo a una rama ajena", () => {
    expect(wouldCreateCycle(tree, "cdt", "ibkr")).toBe(false);
    expect(wouldCreateCycle(tree, "ibkr", "cajita")).toBe(false);
  });

  it("permite quitar el padre", () => {
    expect(wouldCreateCycle(tree, "cajita", null)).toBe(false);
  });

  it("no cuelga con un ciclo que ya existía fuera de la cuenta", () => {
    const broken = [
      { id: "a", parentId: "b" },
      { id: "b", parentId: "a" },
      { id: "c", parentId: null },
    ];
    expect(wouldCreateCycle(broken, "c", "a")).toBe(false);
  });
});

describe("buildAccountTree: agregación sin doble conteo", () => {
  it("el total cuenta el subárbol una sola vez", () => {
    const tree = buildAccountTree(
      [
        acc({ id: "nu", ownBalance: "1000" }),
        acc({ id: "cajita", parentId: "nu", kind: "cajita", ownBalance: "200" }),
      ],
      [],
      "COP",
    );

    expect(tree.summary.grossBalance).toBe("1200.0000");
    expect(tree.summary.netWorth).toBe("1200.0000");
    expect(tree.roots).toHaveLength(1);
    expect(tree.roots[0]!.ownBalanceNative).toBe("1000.0000");
    expect(tree.roots[0]!.subtreeBalanceNative).toBe("1200.0000");
    expect(tree.roots[0]!.children[0]!.subtreeBalanceNative).toBe("200.0000");
  });

  it("el padre no incluye el valor de sus hijos en su valor propio", () => {
    const tree = buildAccountTree(
      [acc({ id: "padre" }), acc({ id: "hijo", parentId: "padre", ownBalance: "500" })],
      [],
      "COP",
    );

    expect(tree.roots[0]!.ownBalanceNative).toBe("0.0000");
    expect(tree.roots[0]!.subtreeBalanceNative).toBe("500.0000");
    expect(tree.summary.grossBalance).toBe("500.0000");
  });

  it("sumar varias raíces no repite hijos", () => {
    const tree = buildAccountTree(
      [
        acc({ id: "nu", ownBalance: "100" }),
        acc({ id: "cajita", parentId: "nu", ownBalance: "10" }),
        acc({ id: "bancolombia", ownBalance: "300" }),
        acc({ id: "cdt", parentId: "bancolombia", ownBalance: "50" }),
      ],
      [],
      "COP",
    );

    expect(tree.summary.grossBalance).toBe("460.0000");
    expect(tree.summary.netWorth).toBe("460.0000");
  });

  it("una transferencia padre→hijo no cambia el total del subárbol", () => {
    const before = buildAccountTree(
      [acc({ id: "nu", ownBalance: "1000" }), acc({ id: "cajita", parentId: "nu", ownBalance: "0" })],
      [],
      "COP",
    );
    const after = buildAccountTree(
      [acc({ id: "nu", ownBalance: "700" }), acc({ id: "cajita", parentId: "nu", ownBalance: "300" })],
      [],
      "COP",
    );

    expect(after.roots[0]!.subtreeBalanceNative).toBe(before.roots[0]!.subtreeBalanceNative);
    expect(after.summary.netWorth).toBe(before.summary.netWorth);
    expect(after.roots[0]!.ownBalanceNative).not.toBe(before.roots[0]!.ownBalanceNative);
  });

  it("soporta profundidad arbitraria sin repetir valores", () => {
    const chain: AccountRecord[] = [acc({ id: "n0", ownBalance: "1" })];
    for (let i = 1; i <= 20; i++) {
      chain.push(acc({ id: `n${i}`, parentId: `n${i - 1}`, ownBalance: "1" }));
    }

    const tree = buildAccountTree(chain, [], "COP");
    expect(tree.summary.grossBalance).toBe("21.0000");
    expect(tree.roots[0]!.subtreeBalanceNative).toBe("21.0000");
  });

  it("árbol vacío da totales en cero", () => {
    const tree = buildAccountTree([], [], "COP");
    expect(tree.roots).toEqual([]);
    expect(tree.summary).toEqual({
      grossBalance: "0.0000",
      totalDebt: "0.0000",
      netWorth: "0.0000",
      availableCredit: "0.0000",
      buyingPower: "0.0000",
    });
  });
});

describe("buildAccountTree: deudas y cupo", () => {
  it("las tarjetas restan en el neto y su cupo disponible suma al poder de compra", () => {
    const tree = buildAccountTree(
      [
        acc({ id: "banco", ownBalance: "1000000" }),
        acc({
          id: "tarjeta",
          kind: "credit_card",
          isLiability: true,
          creditLimit: "5000000",
          currentDebt: "1200000",
        }),
      ],
      [],
      "COP",
    );

    expect(tree.summary.grossBalance).toBe("1000000.0000");
    expect(tree.summary.totalDebt).toBe("1200000.0000");
    expect(tree.summary.netWorth).toBe("-200000.0000");
    expect(tree.summary.availableCredit).toBe("3800000.0000");
    expect(tree.summary.buyingPower).toBe("3600000.0000");
  });

  it("el cupo disponible nunca es negativo", () => {
    const tree = buildAccountTree(
      [
        acc({
          id: "tarjeta",
          kind: "credit_card",
          isLiability: true,
          creditLimit: "1000000",
          currentDebt: "1500000",
        }),
      ],
      [],
      "COP",
    );

    expect(tree.summary.availableCredit).toBe("0.0000");
    expect(tree.summary.buyingPower).toBe("-1500000.0000");
  });

  it("un crédito (loan) resta en el neto pero no aporta cupo", () => {
    const tree = buildAccountTree(
      [
        acc({ id: "cuenta", ownBalance: "100" }),
        acc({ id: "credito", kind: "loan", isLiability: true, currentDebt: "40" }),
      ],
      [],
      "COP",
    );

    expect(tree.summary.totalDebt).toBe("40.0000");
    expect(tree.summary.netWorth).toBe("60.0000");
    expect(tree.summary.availableCredit).toBe("0.0000");
  });

  it("una deuda bajo un padre no se cuenta dos veces", () => {
    const tree = buildAccountTree(
      [
        acc({ id: "banco", ownBalance: "1000" }),
        acc({ id: "tarjeta", parentId: "banco", kind: "credit_card", isLiability: true, currentDebt: "300", creditLimit: "1000" }),
      ],
      [],
      "COP",
    );

    expect(tree.roots[0]!.subtreeBalanceNative).toBe("700.0000");
    expect(tree.summary.totalDebt).toBe("300.0000");
    expect(tree.summary.netWorth).toBe("700.0000");
    expect(tree.summary.buyingPower).toBe("1400.0000");
  });

  it("un pasivo ignora ownBalance y usa currentDebt", () => {
    const tree = buildAccountTree(
      [acc({ id: "credito", kind: "loan", isLiability: true, ownBalance: "999", currentDebt: "50" })],
      [],
      "COP",
    );

    expect(tree.summary.grossBalance).toBe("0.0000");
    expect(tree.summary.totalDebt).toBe("50.0000");
  });
});

describe("buildAccountTree: multimoneda", () => {
  it("convierte cada cuenta a la moneda nativa", () => {
    const tree = buildAccountTree(
      [
        acc({ id: "cop", ownBalance: "1000" }),
        acc({ id: "usd", currency: "USD", ownBalance: "10" }),
      ],
      USD_COP,
      "COP",
    );

    expect(tree.roots.find((r) => r.id === "usd")!.ownBalanceNative).toBe("40000.0000");
    expect(tree.summary.grossBalance).toBe("41000.0000");
  });

  it("convierte la deuda y el cupo de una tarjeta en dólares", () => {
    const tree = buildAccountTree(
      [
        acc({
          id: "amex",
          kind: "credit_card",
          currency: "USD",
          isLiability: true,
          creditLimit: "1000",
          currentDebt: "250",
        }),
      ],
      USD_COP,
      "COP",
    );

    expect(tree.summary.totalDebt).toBe("1000000.0000");
    expect(tree.summary.availableCredit).toBe("3000000.0000");
    expect(tree.summary.netWorth).toBe("-1000000.0000");
    expect(tree.summary.buyingPower).toBe("2000000.0000");
  });

  it("cruza monedas por pivote cuando no hay tasa directa", () => {
    const rates: FxRateLookup[] = [
      { baseCurrency: "EUR", quoteCurrency: "USD", rate: "1.100000" },
      { baseCurrency: "USD", quoteCurrency: "COP", rate: "4000.000000" },
    ];
    const tree = buildAccountTree([acc({ id: "euros", currency: "EUR", ownBalance: "100" })], rates, "COP");

    expect(tree.summary.grossBalance).toBe("440000.0000");
  });

  it("lanza error si falta la tasa de una moneda con saldo", () => {
    expect(() =>
      buildAccountTree([acc({ id: "usd", currency: "USD", ownBalance: "10" })], [], "COP"),
    ).toThrow(FxRateNotFoundError);
  });

  it("la moneda nativa puede ser distinta de COP", () => {
    const rates: FxRateLookup[] = [{ baseCurrency: "USD", quoteCurrency: "COP", rate: "4000.000000" }];
    const tree = buildAccountTree(
      [acc({ id: "cop", ownBalance: "4000" }), acc({ id: "usd", currency: "USD", ownBalance: "1" })],
      rates,
      "USD",
    );

    expect(tree.nativeCurrency).toBe("USD");
    expect(tree.summary.grossBalance).toBe("2.0000");
  });
});

describe("buildAccountTree: validación de entrada", () => {
  it("rechaza ids duplicados", () => {
    expect(() => buildAccountTree([acc({ id: "a" }), acc({ id: "a" })], [], "COP")).toThrow("duplicada");
  });

  it("rechaza un padre que no existe", () => {
    expect(() => buildAccountTree([acc({ id: "hijo", parentId: "fantasma" })], [], "COP")).toThrow(
      "padre inexistente",
    );
  });

  it("rechaza ciclos entre cuentas", () => {
    expect(() =>
      buildAccountTree(
        [acc({ id: "a", parentId: "b" }), acc({ id: "b", parentId: "a" })],
        [],
        "COP",
      ),
    ).toThrow("ciclo");
  });

  it("rechaza autociclos", () => {
    expect(() => buildAccountTree([acc({ id: "a", parentId: "a" })], [], "COP")).toThrow("ciclo");
  });

  it("no altera el orden ni los campos de entrada", () => {
    const input = [acc({ id: "nu", ownBalance: "1" }), acc({ id: "cajita", parentId: "nu", ownBalance: "2" })];
    const snapshot = JSON.parse(JSON.stringify(input)) as typeof input;
    buildAccountTree(input, [], "COP");
    expect(input).toEqual(snapshot);
  });
});

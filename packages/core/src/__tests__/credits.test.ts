import { describe, expect, it } from "vitest";
import type { AccountKind } from "@lino/contracts";
import {
  type AccountRecord,
  buildAccountTree,
  creditAmounts,
  creditNativeAmounts,
  isCreditKind,
  preorder,
  sumCreditTotals,
  withoutCreditNodes,
} from "../index";

describe("cupo, deuda y disponible", () => {
  it("el disponible es cupo menos deuda", () => {
    expect(creditAmounts({ creditLimit: "1000000", currentDebt: "250000.5" })).toEqual({
      creditLimit: "1000000.0000",
      currentDebt: "250000.5000",
      available: "749999.5000",
    });
  });

  it("si la deuda supera el cupo, el disponible es cero y no negativo", () => {
    expect(creditAmounts({ creditLimit: "100", currentDebt: "150" }).available).toBe("0.0000");
  });

  it("sin cupo (préstamo) no hay cupo ni disponible, solo deuda", () => {
    expect(creditAmounts({ creditLimit: null, currentDebt: "900000" })).toEqual({
      creditLimit: null,
      currentDebt: "900000.0000",
      available: null,
    });
  });

  it("una deuda nula cuenta como cero", () => {
    expect(creditAmounts({ creditLimit: "500", currentDebt: null }).available).toBe("500.0000");
  });

  it("solo tarjetas y préstamos son de crédito", () => {
    const kinds: AccountKind[] = ["credit_card", "loan"];
    expect(kinds.every(isCreditKind)).toBe(true);
    expect(isCreditKind("bank")).toBe(false);
    expect(isCreditKind("cajita")).toBe(false);
  });
});

describe("conversión a moneda nativa", () => {
  it("convierte cupo, deuda y disponible con la tasa del día", () => {
    const amounts = creditAmounts({ creditLimit: "1000", currentDebt: "200" });
    const native = creditNativeAmounts(amounts, "USD", "COP", [{ baseCurrency: "USD", quoteCurrency: "COP", rate: "4000" }]);
    expect(native).toEqual({
      creditLimitNative: "4000000.0000",
      currentDebtNative: "800000.0000",
      availableNative: "3200000.0000",
    });
  });

  it("sin cupo, el valor nativo del cupo es null", () => {
    const amounts = creditAmounts({ creditLimit: null, currentDebt: "10" });
    expect(creditNativeAmounts(amounts, "COP", "COP", []).creditLimitNative).toBeNull();
  });
});

describe("totales de la sección Créditos", () => {
  it("suma en moneda nativa productos de varias monedas", () => {
    const rates = [{ baseCurrency: "USD", quoteCurrency: "COP", rate: "4000" }];
    const card = creditNativeAmounts(creditAmounts({ creditLimit: "2000000", currentDebt: "500000" }), "COP", "COP", rates);
    const usd = creditNativeAmounts(creditAmounts({ creditLimit: "1000", currentDebt: "200" }), "USD", "COP", rates);
    expect(sumCreditTotals([card, usd])).toEqual({
      creditLimit: "6000000.0000",
      currentDebt: "1300000.0000",
      available: "4700000.0000",
    });
  });

  it("un préstamo suma deuda pero no cupo ni disponible", () => {
    const card = creditNativeAmounts(creditAmounts({ creditLimit: "1000", currentDebt: "100" }), "COP", "COP", []);
    const loan = creditNativeAmounts(creditAmounts({ creditLimit: null, currentDebt: "400" }), "COP", "COP", []);
    expect(sumCreditTotals([card, loan])).toEqual({
      creditLimit: "1000.0000",
      currentDebt: "500.0000",
      available: "900.0000",
    });
  });

  it("la deuda de una tarjeta no compensa el disponible de otra", () => {
    const over = creditNativeAmounts(creditAmounts({ creditLimit: "100", currentDebt: "180" }), "COP", "COP", []);
    const fine = creditNativeAmounts(creditAmounts({ creditLimit: "300", currentDebt: "0" }), "COP", "COP", []);
    expect(sumCreditTotals([over, fine]).available).toBe("300.0000");
  });

  it("sin productos, todos los totales son cero", () => {
    expect(sumCreditTotals([])).toEqual({ creditLimit: "0.0000", currentDebt: "0.0000", available: "0.0000" });
  });
});

// Nodo mínimo para la vista de activos: solo los campos que la poda lee.
interface Node {
  id: string;
  kind: AccountKind;
  ownBalanceNative: string;
  subtreeBalanceNative: string;
  children: Node[];
}

function node(id: string, kind: AccountKind, own: string, children: Node[] = []): Node {
  const subtree = children.reduce((sum, child) => sum + Number(child.subtreeBalanceNative), Number(own));
  return { id, kind, ownBalanceNative: own, subtreeBalanceNative: subtree.toFixed(4), children };
}

describe("vista de activos sin créditos", () => {
  it("quita el crédito y sube sus subcuentas sin contar la deuda en el subtotal del padre", () => {
    const tree = [node("banco", "bank", "100", [node("tarjeta", "credit_card", "-50", [node("caja", "cajita", "30")])])];
    const view = withoutCreditNodes(tree);

    expect(view).toHaveLength(1);
    expect(view[0]!.id).toBe("banco");
    expect(view[0]!.children.map((child) => child.id)).toEqual(["caja"]);
    expect(view[0]!.subtreeBalanceNative).toBe("130.0000");
  });

  it("un crédito en la raíz sube sus subcuentas a la raíz", () => {
    const view = withoutCreditNodes([node("tarjeta", "credit_card", "-20", [node("caja", "cajita", "5")])]);
    expect(view.map((n) => n.id)).toEqual(["caja"]);
    expect(view[0]!.subtreeBalanceNative).toBe("5.0000");
  });

  it("no oculta ninguna cuenta de activos y los valores cuadran con el bruto del árbol", () => {
    const records: AccountRecord[] = [
      { id: "banco", parentId: null, name: "Banco", kind: "bank", currency: "COP", ownBalance: "1000", isLiability: false, creditLimit: null, currentDebt: null },
      { id: "tarjeta", parentId: "banco", name: "Tarjeta", kind: "credit_card", currency: "COP", ownBalance: "0", isLiability: true, creditLimit: "900", currentDebt: "300" },
      { id: "caja", parentId: "tarjeta", name: "Caja", kind: "cajita", currency: "COP", ownBalance: "200", isLiability: false, creditLimit: null, currentDebt: null },
      { id: "cuenta", parentId: null, name: "Cuenta", kind: "cash", currency: "COP", ownBalance: "50", isLiability: false, creditLimit: null, currentDebt: null },
    ];
    const built = buildAccountTree(records, [], "COP");
    const view = withoutCreditNodes(built.roots);

    const ids = preorder(view).map((n) => n.id).sort();
    expect(ids).toEqual(["banco", "caja", "cuenta"]);
    const visibleTotal = view.reduce((sum, n) => sum + Number(n.subtreeBalanceNative), 0);
    expect(visibleTotal.toFixed(4)).toBe(built.summary.grossBalance);
  });
});

describe("recorrido en preorden", () => {
  it("visita cada nodo antes que sus hijos y respeta el orden de hermanos", () => {
    const tree = [node("a", "bank", "0", [node("a1", "cash", "0")]), node("b", "bank", "0")];
    expect(preorder(tree).map((n) => n.id)).toEqual(["a", "a1", "b"]);
  });
});

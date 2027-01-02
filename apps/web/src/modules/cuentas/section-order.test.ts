import { describe, expect, it } from "vitest";
import { canMoveInSection, type OrderableAccount, planSectionMove } from "./section-order";

// Cuentas en el orden que entrega el servidor. Los ids de cada nivel siguen el orden de sort_order.
const acc = (id: string, kind: OrderableAccount["kind"], parentId: string | null = null): OrderableAccount => ({ id, kind, parentId });

describe("orden por sección", () => {
  it("mueve un activo entre activos sin mover el crédito intercalado", () => {
    const accounts = [acc("a", "bank"), acc("c", "credit_card"), acc("b", "bank")];
    expect(planSectionMove(accounts, "b", -1)).toEqual({ parentId: null, accountIds: ["b", "c", "a"] });
  });

  it("mueve un crédito entre créditos y deja los activos en su posición", () => {
    const accounts = [acc("c1", "credit_card"), acc("a", "bank"), acc("c2", "credit_card"), acc("b", "cash")];
    expect(planSectionMove(accounts, "c1", 1)).toEqual({ parentId: null, accountIds: ["c2", "a", "c1", "b"] });
  });

  it("un préstamo cuenta como crédito", () => {
    const accounts = [acc("p1", "loan"), acc("a", "bank"), acc("p2", "loan")];
    expect(planSectionMove(accounts, "p2", -1)).toEqual({ parentId: null, accountIds: ["p2", "a", "p1"] });
  });

  it("un crédito que no es raíz se ordena solo con sus hermanas del mismo padre", () => {
    const accounts = [
      acc("banco", "bank"),
      acc("x", "bank", "banco"),
      acc("y", "credit_card", "banco"),
      acc("z", "credit_card", "banco"),
      acc("raiz-credito", "credit_card"),
    ];
    // Solo hay un crédito hijo de "banco" además de "z"; mover "z" arriba intercambia con "y".
    expect(planSectionMove(accounts, "z", -1)).toEqual({ parentId: "banco", accountIds: ["x", "z", "y"] });
    // El crédito de la raíz no cambia: sus hermanas son otras raíces.
    expect(planSectionMove(accounts, "raiz-credito", -1)).toBeNull();
  });

  it("no cambia cuentas de otros niveles", () => {
    const accounts = [acc("p", "bank"), acc("h1", "bank", "p"), acc("h2", "credit_card", "p"), acc("h3", "bank", "p"), acc("q", "bank")];
    const plan = planSectionMove(accounts, "h3", -1);
    // El crédito h2 queda en la tercera posición del nivel; los activos intercambian h1 y h3.
    expect(plan).toEqual({ parentId: "p", accountIds: ["h3", "h2", "h1"] });
    expect(plan?.accountIds).not.toContain("q");
  });

  it("devuelve null en los bordes de la sección y para ids desconocidos", () => {
    const accounts = [acc("a", "bank"), acc("c", "credit_card"), acc("b", "bank")];
    expect(planSectionMove(accounts, "a", -1)).toBeNull();
    expect(planSectionMove(accounts, "b", 1)).toBeNull();
    expect(planSectionMove(accounts, "c", -1)).toBeNull();
    expect(planSectionMove(accounts, "no-existe", 1)).toBeNull();
  });

  it("canMoveInSection coincide con planSectionMove", () => {
    const accounts = [acc("a", "bank"), acc("c", "credit_card"), acc("b", "bank")];
    expect(canMoveInSection(accounts, "b", -1)).toBe(true);
    expect(canMoveInSection(accounts, "a", -1)).toBe(false);
    expect(canMoveInSection(accounts, "c", 1)).toBe(false);
  });
});

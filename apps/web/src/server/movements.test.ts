import { describe, expect, it } from "vitest";
import { type MovementAccount, type MovementInput, planMovement } from "./movements";

const bank: MovementAccount = { id: "b", currency: "COP", isLiability: false, ownBalance: "1000.0000", currentDebt: null };
const wallet: MovementAccount = { id: "w", currency: "COP", isLiability: false, ownBalance: "50.0000", currentDebt: null };
const card: MovementAccount = { id: "c", currency: "COP", isLiability: true, ownBalance: "0.0000", currentDebt: "200.0000" };
const usd: MovementAccount = { id: "u", currency: "USD", isLiability: false, ownBalance: "10.0000", currentDebt: null };

function input(partial: Partial<MovementInput>): MovementInput {
  return { type: "expense", amount: "10", currency: "COP", fromAccountId: null, toAccountId: null, ...partial };
}

describe("planMovement", () => {
  it("un gasto resta del origen", () => {
    const [change] = planMovement(input({ type: "expense", amount: "120.5", fromAccountId: "b" }), bank, undefined);
    expect(change).toEqual({ accountId: "b", ownBalance: "879.5000", currentDebt: null });
  });

  it("un gasto con tarjeta sube la deuda y no toca el saldo", () => {
    const [change] = planMovement(input({ type: "expense", amount: "30", fromAccountId: "c" }), card, undefined);
    expect(change).toEqual({ accountId: "c", ownBalance: "0.0000", currentDebt: "230.0000" });
  });

  it("un pago a tarjeta resta del banco y baja la deuda", () => {
    const changes = planMovement(
      input({ type: "transfer", amount: "80", fromAccountId: "b", toAccountId: "c" }),
      bank,
      card,
    );
    expect(changes).toEqual([
      { accountId: "b", ownBalance: "920.0000", currentDebt: null },
      { accountId: "c", ownBalance: "0.0000", currentDebt: "120.0000" },
    ]);
  });

  it("rechaza un pago mayor que la deuda", () => {
    expect(() => planMovement(input({ type: "transfer", amount: "250", fromAccountId: "b", toAccountId: "c" }), bank, card)).toThrow(
      "El pago supera la deuda de la cuenta",
    );
  });

  it("un ingreso suma al destino", () => {
    const [change] = planMovement(input({ type: "income", amount: "5", toAccountId: "w" }), undefined, wallet);
    expect(change).toEqual({ accountId: "w", ownBalance: "55.0000", currentDebt: null });
  });

  it("una transferencia entre propias cambia dos saldos y conserva el total", () => {
    const changes = planMovement(input({ type: "transfer", amount: "100", fromAccountId: "b", toAccountId: "w" }), bank, wallet);
    const total = changes.reduce((acc, c) => acc + Number(c.ownBalance), 0);
    expect(total).toBe(1050);
  });

  it("un ajuste de valoración acepta montos negativos", () => {
    const [change] = planMovement(
      input({ type: "valuation_adjustment", amount: "-25.5", toAccountId: "u", currency: "USD" }),
      undefined,
      usd,
    );
    expect(change).toEqual({ accountId: "u", ownBalance: "-15.5000", currentDebt: null });
  });

  it("rechaza una moneda distinta a la de la cuenta", () => {
    expect(() => planMovement(input({ type: "expense", currency: "USD", fromAccountId: "b" }), bank, undefined)).toThrow(
      "moneda de la cuenta (COP)",
    );
  });

  it("rechaza combinaciones de origen y destino que no corresponden al tipo", () => {
    expect(() => planMovement(input({ type: "income", toAccountId: "w", fromAccountId: "b" }), bank, wallet)).toThrow();
    expect(() => planMovement(input({ type: "expense" }), undefined, undefined)).toThrow();
    expect(() => planMovement(input({ type: "transfer", fromAccountId: "b" }), bank, undefined)).toThrow();
  });

  it("un ajuste de valoración no aplica a pasivos", () => {
    expect(() =>
      planMovement(input({ type: "valuation_adjustment", amount: "5", toAccountId: "c" }), undefined, card),
    ).toThrow("pasivo");
  });
});

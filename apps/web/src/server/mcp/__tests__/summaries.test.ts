import { describe, expect, it } from "vitest";
import {
  summarizeAccountUpsert,
  summarizeCardDebt,
  summarizeCdtUpsert,
  summarizeManualBalance,
  summarizeTransaction,
  summarizeTransactionUpdate,
} from "../summaries";

const ID = "0b8f7c2e-1111-4a2b-9c3d-123456789abc";

describe("resúmenes de propuestas", () => {
  it("describe la creación de una cuenta con su tipo y moneda", () => {
    expect(summarizeAccountUpsert({ name: "Nu", kind: "cash", currency: "COP" })).toBe(
      "Crear cuenta «Nu» (efectivo, COP)",
    );
  });

  it("describe la edición con los campos que cambian", () => {
    expect(summarizeAccountUpsert({ id: ID, name: "Nu Viaje" })).toBe("Editar cuenta 0b8f7c2e: nombre «Nu Viaje»");
  });

  it("muestra la tasa E.A. del CDT en porcentaje", () => {
    const text = summarizeCdtUpsert({
      name: "CDT 180",
      currency: "COP",
      cdt: { principal: "1000000", annualRateEa: "0.105", termDays: 180 },
    });
    expect(text).toBe("Crear CDT «CDT 180»: capital 1000000 COP, 10.50 % E.A., 180 días");
  });

  it("resume saldos y deudas sin mostrar el id completo", () => {
    expect(summarizeManualBalance({ accountId: ID, ownBalance: "2500.00" })).toBe(
      "Fijar saldo propio de la cuenta 0b8f7c2e en 2500.00",
    );
    expect(summarizeCardDebt({ accountId: ID, currentDebt: "300", creditLimit: "5000" })).toBe(
      "Fijar deuda de la cuenta 0b8f7c2e en 300, cupo 5000",
    );
  });

  it("traduce el tipo de movimiento y agrega la descripción", () => {
    expect(
      summarizeTransaction({ type: "expense", amount: "120.5", currency: "COP", description: "Almuerzo", category: "Comida" }),
    ).toBe("Registrar gasto de 120.5 COP (Almuerzo · Comida)");
    expect(summarizeTransaction({ type: "valuation_adjustment", amount: "-10", currency: "USD" })).toBe(
      "Registrar ajuste de valoración de -10 USD",
    );
  });

  it("describe qué cambia en la edición de un movimiento", () => {
    expect(summarizeTransactionUpdate({ id: ID, type: "income", description: "x" })).toBe(
      "Editar movimiento 0b8f7c2e: tipo ingreso, descripción",
    );
    expect(summarizeTransactionUpdate({ id: ID })).toBe("Editar movimiento 0b8f7c2e");
  });
});

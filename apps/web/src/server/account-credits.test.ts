import { describe, expect, it } from "vitest";
import type { AccountKind } from "@lino/contracts";
import { buildAccountsResponse, type ActiveAccounts } from "./accounts";

type Row = ActiveAccounts["rows"][number];

// Fila completa de la tabla accounts, con valores por defecto. Cada prueba cambia solo lo que necesita.
function row(overrides: Partial<Row> & { id: string; name: string; kind: AccountKind }): Row {
  const liability = overrides.kind === "credit_card" || overrides.kind === "loan";
  return {
    userId: "usuario-prueba",
    parentId: null,
    institution: null,
    currency: "COP",
    ownBalance: "0",
    syncSource: "manual",
    externalRef: null,
    nameCustom: false,
    creditLimit: null,
    currentDebt: liability ? "0" : null,
    cardType: null,
    billingDay: null,
    dueDay: null,
    isLiability: liability,
    archivedAt: null,
    annualRateEa: null,
    lastAccruedOn: null,
    sortOrder: 0,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  } as Row;
}

const USD_RATES = [{ baseCurrency: "USD" as const, quoteCurrency: "COP" as const, rate: "4000" }];
const active = (rows: Row[]): ActiveAccounts => ({ rows, cdtById: new Map() });

describe("sección Créditos en la respuesta de cuentas", () => {
  it("lista tarjetas y préstamos fuera de los activos, con cupo, deuda y disponible", () => {
    const rows = [
      row({ id: "00000000-0000-4000-8000-000000000001", name: "Cuenta", kind: "bank", ownBalance: "1000" }),
      row({
        id: "00000000-0000-4000-8000-000000000002",
        name: "Visa",
        kind: "credit_card",
        institution: "Bancolombia",
        cardType: "Visa Oro",
        creditLimit: "1000000",
        currentDebt: "250000",
      }),
      row({ id: "00000000-0000-4000-8000-000000000003", name: "Libre", kind: "loan", institution: "Banco X", currentDebt: "900000" }),
    ];
    const response = buildAccountsResponse(active(rows), [], "COP");

    expect(response.credits.products.map((p) => p.name)).toEqual(["Visa", "Libre"]);
    const visa = response.credits.products[0]!;
    expect(visa).toMatchObject({ institution: "Bancolombia", cardType: "Visa Oro", creditLimit: "1000000.0000", currentDebt: "250000.0000", available: "750000.0000" });
    const loan = response.credits.products[1]!;
    expect(loan.creditLimit).toBeNull();
    expect(loan.available).toBeNull();
    expect(loan.currentDebt).toBe("900000.0000");
  });

  it("los totales suman en moneda nativa productos de distintas monedas usando la TRM", () => {
    const rows = [
      row({ id: "00000000-0000-4000-8000-0000000000a1", name: "Visa COP", kind: "credit_card", creditLimit: "2000000", currentDebt: "500000" }),
      row({ id: "00000000-0000-4000-8000-0000000000a2", name: "Amex USD", kind: "credit_card", currency: "USD", creditLimit: "1000", currentDebt: "200" }),
    ];
    const response = buildAccountsResponse(active(rows), USD_RATES, "COP");

    const usd = response.credits.products.find((p) => p.name === "Amex USD")!;
    expect(usd.currency).toBe("USD");
    expect(usd.currentDebt).toBe("200.0000");
    expect(usd.currentDebtNative).toBe("800000.0000");
    expect(usd.availableNative).toBe("3200000.0000");
    expect(response.credits.totals).toEqual({
      creditLimit: "6000000.0000",
      currentDebt: "1300000.0000",
      available: "4700000.0000",
    });
  });

  it("los créditos no se cuentan dos veces: el árbol de activos sigue teniendo el neto de deudas", () => {
    const rows = [
      row({ id: "00000000-0000-4000-8000-0000000000b1", name: "Banco", kind: "bank", ownBalance: "1000" }),
      row({ id: "00000000-0000-4000-8000-0000000000b2", name: "Visa", kind: "credit_card", parentId: "00000000-0000-4000-8000-0000000000b1", creditLimit: "900", currentDebt: "300" }),
    ];
    const response = buildAccountsResponse(active(rows), [], "COP");
    expect(response.summary.totalDebt).toBe("300.0000");
    expect(response.summary.netWorth).toBe("700.0000");
    expect(response.credits.products).toHaveLength(1);
    expect(response.credits.products[0]!.parentId).toBe("00000000-0000-4000-8000-0000000000b1");
  });

  it("sin créditos, la sección queda vacía y los totales en cero", () => {
    const response = buildAccountsResponse(active([row({ id: "00000000-0000-4000-8000-0000000000c1", name: "Billetera", kind: "cash", ownBalance: "10" })]), [], "COP");
    expect(response.credits).toEqual({
      products: [],
      totals: { creditLimit: "0.0000", currentDebt: "0.0000", available: "0.0000" },
    });
  });

  it("sin tasa para la moneda de un crédito, falla en vez de sumar monedas distintas", () => {
    const rows = [row({ id: "00000000-0000-4000-8000-0000000000d1", name: "Amex USD", kind: "credit_card", currency: "USD", creditLimit: "1000" })];
    expect(() => buildAccountsResponse(active(rows), [], "COP")).toThrow(/No hay tasa de USD a COP/);
  });
});

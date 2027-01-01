import { describe, expect, it } from "vitest";
import { CreateAccountInputSchema, UpdateAccountInputSchema, UpsertAccountMcpInputSchema } from "@lino/contracts";

const KEY = "clave-de-prueba-1";

describe("tasa E.A. de las cajitas en los contratos", () => {
  it("acepta una tasa en una cajita", () => {
    const parsed = CreateAccountInputSchema.parse({ name: "Viaje", kind: "cajita", currency: "COP", annualRateEa: "0.094", idempotencyKey: KEY });
    expect(parsed.annualRateEa).toBe("0.094");
  });

  it("rechaza tasas negativas", () => {
    expect(() =>
      CreateAccountInputSchema.parse({ name: "Viaje", kind: "cajita", currency: "COP", annualRateEa: "-0.01", idempotencyKey: KEY }),
    ).toThrow();
    expect(() => UpdateAccountInputSchema.parse({ id: "0b8f7c2e-0000-4000-8000-000000000000", annualRateEa: "-0.5", idempotencyKey: KEY })).toThrow();
  });

  it("rechaza tasas mayores a 100 % E.A.", () => {
    expect(() =>
      CreateAccountInputSchema.parse({ name: "Viaje", kind: "cajita", currency: "COP", annualRateEa: "1.5", idempotencyKey: KEY }),
    ).toThrow();
  });

  it("rechaza la tasa en otros tipos de cuenta", () => {
    expect(() =>
      CreateAccountInputSchema.parse({ name: "Nu", kind: "bank", currency: "COP", annualRateEa: "0.05", idempotencyKey: KEY }),
    ).toThrow("Solo una cajita");
    expect(() =>
      UpsertAccountMcpInputSchema.parse({ name: "Nu", kind: "bank", currency: "COP", annualRateEa: "0.05", idempotencyKey: KEY }),
    ).toThrow("Solo una cajita");
  });

  it("permite quitar la tasa con null", () => {
    const parsed = UpdateAccountInputSchema.parse({ id: "0b8f7c2e-0000-4000-8000-000000000000", annualRateEa: null, idempotencyKey: KEY });
    expect(parsed.annualRateEa).toBeNull();
  });
});

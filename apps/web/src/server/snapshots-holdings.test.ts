import { describe, expect, it } from "vitest";
import type { FxRateLookup } from "@lino/core";
import { holdingValueLocal } from "./snapshots";

const RATES: FxRateLookup[] = [{ baseCurrency: "USD", quoteCurrency: "COP", rate: "4000.000000" }];

describe("valor de un holding en la moneda de la cuenta", () => {
  it("convierte el valor en USD a una cuenta en COP", () => {
    expect(holdingValueLocal("100.0000", null, "COP", "COP", RATES)).toBe("400000.0000");
  });

  it("usa el valor nativo si no hay valor en USD", () => {
    expect(holdingValueLocal(null, "250000.0000", "COP", "COP", RATES)).toBe("250000.0000");
  });

  it("devuelve null si no hay tasa para convertirlo", () => {
    expect(holdingValueLocal("100.0000", null, "COP", "EUR", [])).toBeNull();
  });

  it("devuelve null si el holding no tiene ningún valor", () => {
    expect(holdingValueLocal(null, null, "COP", "COP", RATES)).toBeNull();
  });
});

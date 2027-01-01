import { describe, expect, it } from "vitest";
import { toIntegrationPreview } from "../preview";
import type { ProviderSnapshot } from "../types";

const holding = (assetSymbol: string, valueLocal: string | null) => ({
  assetSymbol,
  quantity: "1.0000000000",
  priceLocal: null,
  valueLocal,
  currency: "USD" as const,
});

const snapshot = (rootHoldings: ProviderSnapshot["root"]["holdings"], accounts: ProviderSnapshot["accounts"]): ProviderSnapshot => ({
  provider: "ibkr",
  root: { externalRef: "ibkr", name: "IBKR", kind: "broker", institution: "IBKR", currency: "USD", ownBalance: "0.0000", holdings: rootHoldings },
  accounts,
  unreadRefs: [],
  warnings: ["aviso de prueba"],
});

const portfolio = {
  externalRef: "U1",
  name: "Largo plazo",
  alias: null,
  model: null,
  kind: "portfolio" as const,
  institution: "IBKR",
  currency: "USD" as const,
  ownBalance: "100.0000",
  holdings: [holding("AAPL", "100.0000")],
};

describe("vista previa de integraciones", () => {
  it("omite la raíz sin holdings y muestra solo los portafolios", () => {
    const preview = toIntegrationPreview(snapshot([], [portfolio]));
    expect(preview.accounts.map((a) => a.name)).toEqual(["Largo plazo"]);
    expect(preview.warnings).toEqual(["aviso de prueba"]);
  });

  it("muestra la raíz cuando tiene holdings y conserva los valores sin precio", () => {
    const preview = toIntegrationPreview(snapshot([holding("NOPRICE", null)], [portfolio]));
    expect(preview.accounts.map((a) => a.name)).toEqual(["IBKR", "Largo plazo"]);
    expect(preview.accounts[0]?.holdings[0]).toEqual({ assetSymbol: "NOPRICE", quantity: "1.0000000000", currency: "USD", valueLocal: null });
  });
});

import { describe, expect, it } from "vitest";
import { AnalysisResponseSchema, type AnalysisResponse } from "@lino/contracts";
import { computeRiskIndicators } from "@lino/core";

// Respuesta mínima y válida: un nodo con hijo, uno con activos y otro con nota de desglose.
const sample: AnalysisResponse = {
  period: { key: "1M", start: "2027-03-01", end: "2027-03-10", baseDate: "2027-03-01", endDate: "2027-03-10", live: true },
  nativeCurrency: "COP",
  status: "ready",
  message: null,
  startValue: "1000000.0000",
  endValue: "1250000.0000",
  change: "250000.0000",
  changePct: "25.00",
  text: "En el último mes el total varió +25,0 % (+$ 250.000).",
  components: [{ label: "Viaje", amount: "300000.0000", points: "30.00" }],
  attribution: {
    nodes: [
      {
        id: "nu",
        name: "Nu",
        performance: "50000.0000",
        transfers: "-300000.0000",
        amount: "-250000.0000",
        subtreeAmount: "50000.0000",
        points: "-25.00",
        assets: null,
        assetsNote: null,
        children: [
          {
            id: "viaje",
            name: "Viaje",
            performance: "0.0000",
            transfers: "300000.0000",
            amount: "300000.0000",
            subtreeAmount: "300000.0000",
            points: "30.00",
            assets: [{ label: "Efectivo y otros movimientos del nodo", amount: "0.0000", quantityEffect: null, priceEffect: null }],
            assetsNote: null,
            children: [],
          },
        ],
      },
    ],
    externalFlow: "200000.0000",
    fxEffect: "0.0000",
    residual: "0.0000",
  },
  metrics: {
    days: 9,
    absoluteChange: "250000.0000",
    twrPct: "4.17",
    maxDrawdownPct: "0.00",
    currentDrawdownPct: "0.00",
    cagrPct: null,
    projection: { basis: "twr_periodo", ratePct: "4.17", projectedNetWorth: "1302083.3333", yieldGain: null },
    skippedDays: 0,
  },
  forecast: { trend: "positiva", monthlyChangePct: "2.10", projectedNetWorth: "1300000.0000", yieldGrowth: null },
  risk: {
    riskFree: { origin: "none", annualPct: null, asOf: null, source: null, reason: "Configúrala en Perfil → Ajustes." },
    total: computeRiskIndicators([], null),
    accounts: [],
  },
  series: [{ date: "2027-03-01", grossBalance: "1000000.0000", netWorth: "1000000.0000", buyingPower: "1000000.0000" }],
};

describe("contrato de la respuesta de análisis", () => {
  it("acepta una respuesta con árbol anidado, activos y métricas", () => {
    expect(AnalysisResponseSchema.parse(sample).attribution?.nodes[0]?.children[0]?.name).toBe("Viaje");
  });

  it("rechaza un monto que no es texto decimal", () => {
    const broken = { ...sample, change: 250000 } as unknown;
    expect(AnalysisResponseSchema.safeParse(broken).success).toBe(false);
  });

  it("rechaza un estado desconocido", () => {
    const broken = { ...sample, status: "otro" } as unknown;
    expect(AnalysisResponseSchema.safeParse(broken).success).toBe(false);
  });
});

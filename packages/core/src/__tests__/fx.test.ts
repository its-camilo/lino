import { describe, expect, it } from "vitest";
import { convertAmount, FxRateNotFoundError, type FxRateLookup, parseDatosGovTrm, resolveFxRate } from "../fx";

const TRM_USD_COP: FxRateLookup = { baseCurrency: "USD", quoteCurrency: "COP", rate: "4000.000000" };
const EUR_USD: FxRateLookup = { baseCurrency: "EUR", quoteCurrency: "USD", rate: "1.100000" };

describe("resolveFxRate", () => {
  it("misma moneda da 1", () => {
    expect(resolveFxRate("COP", "COP", [])).toBe("1.000000000000");
  });

  it("usa la tasa directa", () => {
    expect(resolveFxRate("USD", "COP", [TRM_USD_COP])).toBe("4000.000000000000");
  });

  it("invierte la tasa cuando solo existe el par contrario", () => {
    expect(resolveFxRate("COP", "USD", [TRM_USD_COP])).toBe("0.000250000000");
  });

  it("prefiere la directa sobre la inversa", () => {
    const rates: FxRateLookup[] = [
      { baseCurrency: "COP", quoteCurrency: "USD", rate: "0.000300" },
      TRM_USD_COP,
    ];
    expect(resolveFxRate("COP", "USD", rates)).toBe("0.000300000000");
  });

  it("cruza por USD cuando no hay tasa directa", () => {
    expect(resolveFxRate("EUR", "COP", [EUR_USD, TRM_USD_COP])).toBe("4400.000000000000");
  });

  it("cruza por USD cuando el origen es COP", () => {
    expect(resolveFxRate("COP", "EUR", [EUR_USD, TRM_USD_COP])).toBe("0.000227272727");
  });

  it("cruza con tramos invertidos", () => {
    const usdEur: FxRateLookup = { baseCurrency: "USD", quoteCurrency: "EUR", rate: "0.909091" };
    // 1 / 0,909091 = 1,099998900... EUR por USD inverso; × 4000 COP por USD.
    expect(resolveFxRate("EUR", "COP", [usdEur, TRM_USD_COP])).toBe("4399.999560000000");
  });

  it("lanza FxRateNotFoundError sin tasa ni pivote", () => {
    expect(() => resolveFxRate("EUR", "COP", [TRM_USD_COP])).toThrow(FxRateNotFoundError);
    expect(() => resolveFxRate("BTC", "COP", [])).toThrow("No hay tasa de BTC a COP");
  });
});

describe("convertAmount", () => {
  it("convierte con la tasa directa", () => {
    expect(convertAmount("10", "USD", "COP", [TRM_USD_COP])).toBe("40000.0000");
  });

  it("devuelve la misma moneda con 4 decimales", () => {
    expect(convertAmount("12.5", "COP", "COP", [])).toBe("12.5000");
  });

  it("redondea el resultado a 4 decimales, medio hacia afuera", () => {
    // 1 COP = 0,00025 USD exacto; con 4 decimales queda 0,0003.
    expect(convertAmount("1", "COP", "USD", [TRM_USD_COP])).toBe("0.0003");
  });

  it("conserva precisión en montos grandes", () => {
    expect(convertAmount("123456789.1234", "USD", "COP", [TRM_USD_COP])).toBe("493827156493.6000");
  });

  it("acepta montos negativos", () => {
    expect(convertAmount("-2.5", "USD", "COP", [TRM_USD_COP])).toBe("-10000.0000");
  });

  it("rechaza montos que no son decimales", () => {
    expect(() => convertAmount("1.000,5", "USD", "COP", [TRM_USD_COP])).toThrow("Número decimal inválido");
  });
});

describe("parseDatosGovTrm", () => {
  // Filas reales del dataset ceyp-9c7c (consultadas el 30-dic-2026).
  const rows = [
    { valor: "3466.66", vigenciadesde: "2026-12-31T00:00:00.000", vigenciahasta: "2027-01-04T00:00:00.000" },
    { valor: "3419.64", vigenciadesde: "2026-12-30T00:00:00.000", vigenciahasta: "2026-12-30T00:00:00.000" },
  ];

  it("convierte cada fila en FxRate de USD a COP", () => {
    expect(parseDatosGovTrm(rows)).toEqual([
      { date: "2026-12-31", baseCurrency: "USD", quoteCurrency: "COP", rate: "3466.66", source: "datos.gov.co" },
      { date: "2026-12-30", baseCurrency: "USD", quoteCurrency: "COP", rate: "3419.64", source: "datos.gov.co" },
    ]);
  });

  it("devuelve lista vacía para una respuesta vacía", () => {
    expect(parseDatosGovTrm([])).toEqual([]);
  });

  it("rechaza filas sin valor o con fecha mal formada", () => {
    expect(() => parseDatosGovTrm([{ vigenciadesde: "2026-12-30T00:00:00.000" }])).toThrow();
    expect(() => parseDatosGovTrm([{ valor: "0", vigenciadesde: "2026-12-30T00:00:00.000" }])).toThrow();
    expect(() => parseDatosGovTrm([{ valor: "3400", vigenciadesde: "30/12/2026" }])).toThrow();
    expect(() => parseDatosGovTrm([{ valor: "3400.5.1", vigenciadesde: "2026-12-30T00:00:00.000" }])).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { dailyRiskFreeRate, overnightAverageRate } from "../index";

// Filas con la forma de datos.gov.co (axk9-g2nh): fechacorte, tasa (porcentaje) y monto.
const ROWS = [
  { fechacorte: "2026-12-28T00:00:00.000", tasa: "12.3", monto: "100" },
  { fechacorte: "2026-12-29T00:00:00.000", tasa: "12.4", monto: "100" },
  { fechacorte: "2026-12-29T00:00:00.000", tasa: "12.6", monto: "300" },
];

describe("overnightAverageRate", () => {
  it("promedia por monto la última fecha no futura: (12,4 · 100 + 12,6 · 300) / 400 = 12,55 %", () => {
    // Las filas del 31 de diciembre quedan fuera si la consulta es el 30: fecha futura.
    const rows = [...ROWS, { fechacorte: "2026-12-31T00:00:00.000", tasa: "99", monto: "100" }];
    expect(overnightAverageRate(rows, "2026-12-30")).toEqual({
      date: "2026-12-29",
      annualFraction: "0.125500",
      rows: 2,
    });
  });

  it("usa una fecha anterior si la pedida no tiene filas", () => {
    expect(overnightAverageRate(ROWS, "2026-12-28")).toEqual({ date: "2026-12-28", annualFraction: "0.123000", rows: 1 });
  });

  it("ignora filas sin monto positivo, con tasa inválida o sin fecha", () => {
    const rows = [
      ...ROWS,
      { fechacorte: "2026-12-29T00:00:00.000", tasa: "50", monto: "0" },
      { fechacorte: "2026-12-29T00:00:00.000", tasa: "abc", monto: "10" },
      { fechacorte: "", tasa: "40", monto: "10" },
      { fechacorte: "2026-12-29T00:00:00.000", tasa: "40" },
    ];
    expect(overnightAverageRate(rows, "2026-12-30")?.annualFraction).toBe("0.125500");
  });

  it("acepta tasa y monto como número, como los devuelve Socrata a veces", () => {
    const rows = [{ fechacorte: "2026-12-29T00:00:00.000", tasa: 12.4595, monto: 1000 }];
    expect(overnightAverageRate(rows, "2026-12-30")).toEqual({
      date: "2026-12-29",
      annualFraction: "0.124595",
      rows: 1,
    });
  });

  it("devuelve null sin filas utilizables", () => {
    expect(overnightAverageRate([], "2026-12-30")).toBeNull();
    expect(overnightAverageRate(ROWS, "2026-12-01")).toBeNull();
  });
});

describe("dailyRiskFreeRate", () => {
  it("convierte 12,4595 % E.A. a diario: 1,124595^(1/365) − 1 = 0,0003217585", () => {
    expect(dailyRiskFreeRate("0.124595")).toBeCloseTo(0.0003217585, 9);
  });

  it("con tasa cero, la diaria también es cero", () => {
    expect(dailyRiskFreeRate("0.000000")).toBe(0);
  });

  it("compone a 365 días hasta la tasa anual", () => {
    expect((1 + dailyRiskFreeRate("0.124595")) ** 365 - 1).toBeCloseTo(0.124595, 9);
  });
});

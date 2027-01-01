import { describe, expect, it } from "vitest";
import {
  bogotaDate,
  computeForecast,
  computeVariation,
  resolvePeriodRange,
} from "../periods";

// Instantes de referencia en UTC. Bogotá está 5 horas detrás.
const NOW_DEC_30 = "2026-12-30T17:00:00Z"; // 30-dic-2026, 12:00 en Bogotá

describe("bogotaDate", () => {
  it("usa la fecha civil de Bogotá, no la de UTC", () => {
    expect(bogotaDate("2026-12-31T03:00:00Z")).toBe("2026-12-30");
    expect(bogotaDate("2026-12-31T04:59:59Z")).toBe("2026-12-30");
    expect(bogotaDate("2026-12-31T05:00:00Z")).toBe("2026-12-31");
  });

  it("rechaza instantes inválidos", () => {
    expect(() => bogotaDate("no es fecha")).toThrow("Instante inválido");
  });
});

describe("resolvePeriodRange", () => {
  it("1S: últimos 7 días hasta hoy", () => {
    expect(resolvePeriodRange("1S", NOW_DEC_30)).toEqual({ start: "2026-12-23", end: "2026-12-30" });
  });

  it("1M: último mes calendario", () => {
    expect(resolvePeriodRange("1M", NOW_DEC_30)).toEqual({ start: "2026-11-30", end: "2026-12-30" });
  });

  it("1M recorta al último día del mes destino", () => {
    expect(resolvePeriodRange("1M", "2026-03-31T17:00:00Z")).toEqual({ start: "2026-02-28", end: "2026-03-31" });
    expect(resolvePeriodRange("1M", "2024-03-31T17:00:00Z")).toEqual({ start: "2024-02-29", end: "2024-03-31" });
  });

  it("1M cruza el cambio de año", () => {
    expect(resolvePeriodRange("1M", "2027-01-15T17:00:00Z")).toEqual({ start: "2026-12-15", end: "2027-01-15" });
  });

  it("MTD: desde el día 1 del mes actual", () => {
    expect(resolvePeriodRange("MTD", NOW_DEC_30)).toEqual({ start: "2026-12-01", end: "2026-12-30" });
  });

  it("1A: último año calendario, con 29 de febrero", () => {
    expect(resolvePeriodRange("1A", NOW_DEC_30)).toEqual({ start: "2025-12-30", end: "2026-12-30" });
    expect(resolvePeriodRange("1A", "2024-02-29T17:00:00Z")).toEqual({ start: "2023-02-28", end: "2024-02-29" });
  });

  it("YTD: desde el 1 de enero", () => {
    expect(resolvePeriodRange("YTD", NOW_DEC_30)).toEqual({ start: "2026-01-01", end: "2026-12-30" });
  });

  it("usa el día de Bogotá aunque en UTC ya sea otro día", () => {
    // 01:00 UTC del 31 es 20:00 del 30 en Bogotá.
    expect(resolvePeriodRange("MTD", "2026-12-31T01:00:00Z")).toEqual({ start: "2026-12-01", end: "2026-12-30" });
  });

  it("custom: usa las fechas dadas", () => {
    expect(resolvePeriodRange("custom", NOW_DEC_30, { start: "2026-06-01", end: "2026-06-30" })).toEqual({
      start: "2026-06-01",
      end: "2026-06-30",
    });
  });

  it("custom: un solo día es válido", () => {
    expect(resolvePeriodRange("custom", NOW_DEC_30, { start: "2026-06-01", end: "2026-06-01" })).toEqual({
      start: "2026-06-01",
      end: "2026-06-01",
    });
  });

  it("custom: exige fechas, orden correcto y formato", () => {
    expect(() => resolvePeriodRange("custom", NOW_DEC_30)).toThrow("requiere fechas");
    expect(() =>
      resolvePeriodRange("custom", NOW_DEC_30, { start: "2026-07-01", end: "2026-06-01" }),
    ).toThrow("no puede ser posterior");
    expect(() =>
      resolvePeriodRange("custom", NOW_DEC_30, { start: "01/06/2026", end: "2026-06-30" }),
    ).toThrow();
    expect(() =>
      resolvePeriodRange("custom", NOW_DEC_30, { start: "2026-02-30", end: "2026-06-30" }),
    ).toThrow();
  });
});

describe("computeVariation", () => {
  it("sin snapshots no hay variación", () => {
    expect(computeVariation([])).toBeNull();
  });

  it("un solo snapshot: variación cero", () => {
    expect(computeVariation([{ date: "2026-12-30", netWorth: "1000" }])).toEqual({
      startValue: "1000.0000",
      endValue: "1000.0000",
      absoluteChange: "0.0000",
      percentChange: "0.00",
    });
  });

  it("calcula cambio absoluto y porcentual entre primer y último día", () => {
    expect(
      computeVariation([
        { date: "2026-12-01", netWorth: "1000000" },
        { date: "2026-12-15", netWorth: "1100000" },
        { date: "2026-12-30", netWorth: "1240000" },
      ]),
    ).toEqual({
      startValue: "1000000.0000",
      endValue: "1240000.0000",
      absoluteChange: "240000.0000",
      percentChange: "24.00",
    });
  });

  it("ordena por fecha antes de comparar", () => {
    const result = computeVariation([
      { date: "2026-12-30", netWorth: "150" },
      { date: "2026-12-01", netWorth: "100" },
    ]);
    expect(result?.startValue).toBe("100.0000");
    expect(result?.absoluteChange).toBe("50.0000");
    expect(result?.percentChange).toBe("50.00");
  });

  it("variación negativa da porcentaje negativo", () => {
    const result = computeVariation([
      { date: "2026-12-01", netWorth: "200" },
      { date: "2026-12-30", netWorth: "150" },
    ]);
    expect(result).toEqual({
      startValue: "200.0000",
      endValue: "150.0000",
      absoluteChange: "-50.0000",
      percentChange: "-25.00",
    });
  });

  it("con inicio en cero no hay porcentaje", () => {
    const result = computeVariation([
      { date: "2026-12-01", netWorth: "0" },
      { date: "2026-12-30", netWorth: "500" },
    ]);
    expect(result?.absoluteChange).toBe("500.0000");
    expect(result?.percentChange).toBeNull();
  });

  it("redondea el porcentaje a 2 decimales, medio hacia afuera", () => {
    expect(
      computeVariation([
        { date: "2026-12-01", netWorth: "3" },
        { date: "2026-12-30", netWorth: "4" },
      ])?.percentChange,
    ).toBe("33.33");
    expect(
      computeVariation([
        { date: "2026-12-01", netWorth: "8" },
        { date: "2026-12-30", netWorth: "9" },
      ])?.percentChange,
    ).toBe("12.50");
  });

  it("usa base absoluta cuando el inicio es negativo", () => {
    const result = computeVariation([
      { date: "2026-12-01", netWorth: "-100" },
      { date: "2026-12-30", netWorth: "-50" },
    ]);
    expect(result?.percentChange).toBe("50.00");
  });
});

// Serie diaria desde `start` con valor v(x) para x = días desde start.
function series(start: string, count: number, value: (x: number) => number) {
  const origin = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, x) => ({
    date: new Date(origin + x * 86_400_000).toISOString().slice(0, 10),
    netWorth: value(x).toFixed(4),
  }));
}

describe("computeForecast", () => {
  it("sin datos suficientes no hay previsión", () => {
    expect(computeForecast([])).toBeNull();
    expect(computeForecast([{ date: "2026-12-30", netWorth: "100" }])).toBeNull();
  });

  it("solo cuenta la ventana de 30 días", () => {
    // Un punto viejo muy alto no debe pesar en la regresión.
    const old = { date: "2026-10-01", netWorth: "9999999" };
    const recent = series("2026-12-01", 31, (x) => 1000 + 10 * x);
    const forecast = computeForecast([old, ...recent]);
    expect(forecast?.trend).toBe("positiva");
    expect(forecast?.projectedNetWorth).toBe("1600.0000");
  });

  it("crecimiento lineal: positiva y proyección exacta a 30 días", () => {
    // y = 1000 + 10x, x de 0 a 30. Media = 1150. Pendiente 10 por día.
    // Cambio mensual = 300 / 1150 = 26,09 %. Proyección a x = 60: 1600.
    const forecast = computeForecast(series("2026-12-01", 31, (x) => 1000 + 10 * x));
    expect(forecast).toEqual({
      trend: "positiva",
      monthlyChangePct: "26.09",
      projectedNetWorth: "1600.0000",
      yieldGrowth: null,
    });
  });

  it("saldo plano: estable con cambio cero", () => {
    const forecast = computeForecast(series("2026-12-01", 31, () => 5000));
    expect(forecast).toEqual({
      trend: "estable",
      monthlyChangePct: "0.00",
      projectedNetWorth: "5000.0000",
      yieldGrowth: null,
    });
  });

  it("caída fuerte: negativa", () => {
    const forecast = computeForecast(series("2026-12-01", 31, (x) => 10000 - 100 * x));
    expect(forecast?.trend).toBe("negativa");
    expect(Number(forecast?.monthlyChangePct)).toBeLessThan(-1);
  });

  it("umbral: 0,9 % mensual es estable y 1,1 % es positiva", () => {
    // Media = 1000 en la ventana de 31 puntos (y = 1000 + s·(x−15)). Cambio % = 30·s / 1000 · 100.
    const slopeFor = (pct: number) => (pct * 1000) / (100 * 30);
    const stable = computeForecast(series("2026-12-01", 31, (x) => 1000 + slopeFor(0.9) * (x - 15)));
    const up = computeForecast(series("2026-12-01", 31, (x) => 1000 + slopeFor(1.1) * (x - 15)));
    expect(stable?.trend).toBe("estable");
    expect(up?.trend).toBe("positiva");
  });

  it("valor medio cero: sin porcentaje, la tendencia sigue la pendiente", () => {
    const forecast = computeForecast(series("2026-12-01", 31, (x) => x - 15));
    expect(forecast?.monthlyChangePct).toBeNull();
    expect(forecast?.trend).toBe("positiva");
  });

  it("ordena los snapshots antes de ajustar", () => {
    const ordered = series("2026-12-01", 31, (x) => 1000 + 10 * x);
    const reversed = [...ordered].reverse();
    expect(computeForecast(reversed)).toEqual(computeForecast(ordered));
  });
});

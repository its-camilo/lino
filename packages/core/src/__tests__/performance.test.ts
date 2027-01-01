import { describe, expect, it } from "vitest";
import { computePerformance, type PerformancePoint } from "../performance";

// Serie de días consecutivos desde el 1 de enero de 2027.
function series(netWorths: string[], flows: string[] = []): PerformancePoint[] {
  return netWorths.map((netWorth, index) => ({
    date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10),
    netWorth,
    netExternalFlow: flows[index] ?? "0",
  }));
}

describe("computePerformance", () => {
  it("devuelve null con menos de dos puntos", () => {
    expect(computePerformance(series(["100"]))).toBeNull();
    expect(computePerformance([])).toBeNull();
  });

  it("sin flujos, el TWR es el cambio del saldo: 100 → 110 da 10 %", () => {
    const metrics = computePerformance(series(["100", "110"]));
    expect(metrics?.twrPct).toBe("10.00");
    expect(metrics?.days).toBe(1);
    expect(metrics?.maxDrawdownPct).toBe("0.00");
    expect(metrics?.currentDrawdownPct).toBe("0.00");
  });

  it("un aporte no cuenta como rendimiento", () => {
    // Día 2: 100 → 150 con aporte de 50. r = (150 − 100 − 50) / (100 + 50) = 0. TWR = 0.
    const metrics = computePerformance(series(["100", "150"], ["0", "50"]));
    expect(metrics?.twrPct).toBe("0.00");
  });

  it("encadena los retornos diarios y separa un aporte del rendimiento del día", () => {
    // Día 1: 100 → 120 sin flujo: r = 0,20. Día 2: 120 → 150 con aporte 20: r = (150 − 120 − 20) / (120 + 20) = 10/140.
    // Índice: 1,2 · (1 + 10/140) = 1,2 · 1,0714285714 = 1,2857142857 → TWR 28,57 %.
    const metrics = computePerformance(series(["100", "120", "150"], ["0", "0", "20"]));
    expect(metrics?.twrPct).toBe("28.57");
  });

  it("calcula la caída máxima y la actual sobre el índice TWR", () => {
    // Retornos: +20 %, −25 %, +22,22 %. Índice: 1,2 → 0,9 → 1,1. Máximo 1,2. Mínimo posterior 0,9.
    // Caída máxima = 0,9 / 1,2 − 1 = −25 %. Caída actual = 1,1 / 1,2 − 1 = −8,33 %. TWR = +10 %.
    const metrics = computePerformance(series(["100", "120", "90", "110"]));
    expect(metrics?.twrPct).toBe("10.00");
    expect(metrics?.maxDrawdownPct).toBe("-25.00");
    expect(metrics?.currentDrawdownPct).toBe("-8.33");
  });

  it("sin 30 días el CAGR es null y la proyección usa el TWR del periodo", () => {
    // 3 días de 100 a 110: TWR 10 %, proyección = 110 · 1,10 = 121.
    const metrics = computePerformance(series(["100", "105", "100", "110"]));
    expect(metrics?.cagrPct).toBeNull();
    expect(metrics?.projection.basis).toBe("twr_periodo");
    expect(metrics?.projection.ratePct).toBe("10.00");
    expect(metrics?.projection.projectedNetWorth).toBe("121.0000");
  });

  it("con 30 días o más calcula el CAGR y proyecta con él", () => {
    // 30 días de 1000 a 1100 sin flujos: TWR 10 %. CAGR = 1,1^(365/30) − 1 ≈ 218,87 %.
    // Proyección a un año = 1100 · 3,1887 ≈ 3507,5.
    const values = Array.from({ length: 31 }, (_, index) => String(1000 + (100 * index) / 30));
    values[30] = "1100";
    const metrics = computePerformance(series(values));
    expect(metrics?.days).toBe(30);
    expect(metrics?.projection.basis).toBe("cagr");
    const cagr = Number(metrics?.cagrPct);
    expect(cagr).toBeGreaterThan(218.8);
    expect(cagr).toBeLessThan(218.9);
    const projected = Number(metrics?.projection.projectedNetWorth);
    expect(projected).toBeGreaterThan(3507);
    expect(projected).toBeLessThan(3508);
  });

  it("cuenta como cero los días con denominador no positivo", () => {
    // Patrimonio en cero el día 1: el retorno no existe. Se salta y se cuenta.
    const metrics = computePerformance(series(["0", "50", "60"]));
    expect(metrics?.skippedDays).toBe(1);
    // Día 2: (60 − 50) / 50 = 0,2.
    expect(metrics?.twrPct).toBe("20.00");
  });
});

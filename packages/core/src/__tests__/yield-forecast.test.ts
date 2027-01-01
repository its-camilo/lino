import { describe, expect, it } from "vitest";
import { computeForecast, computeYieldForecast, projectYieldBalance } from "../index";

const TODAY = "2026-03-10";

// Serie diaria de 30 días con un patrimonio que sube o baja cada día `step`.
function series(start: number, step: number, days = 30): { date: string; netWorth: string }[] {
  const out: { date: string; netWorth: string }[] = [];
  for (let i = days; i >= 0; i--) {
    const date = new Date(Date.parse(TODAY) - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ date, netWorth: (start + step * (days - i)).toFixed(4) });
  }
  return out;
}

const cajita = { balance: "1000000", annualRateEa: "0.094" };

describe("computeYieldForecast sin cuentas con rendimiento", () => {
  it("devuelve lo mismo que la previsión de siempre", () => {
    const rest = series(1000000, 1000);
    const expected = computeForecast(rest);
    expect(computeYieldForecast(rest, rest[rest.length - 1]!.netWorth, [], TODAY)).toEqual(expected);
  });
});

describe("computeYieldForecast con rendimientos", () => {
  it("sin historial suficiente, proyecta solo el crecimiento de las cuentas con rendimiento", () => {
    const rest = [{ date: TODAY, netWorth: "500000.0000" }];
    const result = computeYieldForecast(rest, "1500000.0000", [cajita], TODAY)!;
    const gain = Number(result.yieldGrowth!.gain);

    expect(result.yieldGrowth!.balance).toBe("1000000.0000");
    expect(gain).toBeGreaterThan(7000);
    expect(gain).toBeLessThan(8000);
    expect(Number(result.projectedNetWorth)).toBeCloseTo(1500000 + gain, 0);
    // Ganancia de unos 0,5 % mensual: dentro del umbral de ±1 %, así que la tendencia es estable.
    expect(result.trend).toBe("estable");
    expect(Number(result.monthlyChangePct)).toBeCloseTo(0.5, 0);
  });

  it("con tendencia positiva del resto, el total sube y el rendimiento se suma", () => {
    const rest = series(1000000, 1000);
    const now = (Number(rest[rest.length - 1]!.netWorth) + 1000000).toFixed(4);
    const result = computeYieldForecast(rest, now, [cajita], TODAY)!;
    const restOnly = computeForecast(rest)!;

    expect(result.trend).toBe("positiva");
    // Total = resto proyectado + saldo con rendimiento de hoy + su ganancia a 30 días.
    const expected = Number(restOnly.projectedNetWorth) + Number(result.yieldGrowth!.balance) + Number(result.yieldGrowth!.gain);
    expect(Number(result.projectedNetWorth)).toBeCloseTo(expected, 0);
  });

  it("con tendencia negativa del resto, el rendimiento sigue sumando", () => {
    const rest = series(1000000, -20000);
    const restNow = rest[rest.length - 1]!.netWorth;
    const now = (Number(restNow) + 1000000).toFixed(4);
    const withYield = computeYieldForecast(rest, now, [cajita], TODAY)!;
    const withoutYield = computeForecast(rest)!;

    expect(Number(withYield.projectedNetWorth)).toBeGreaterThan(Number(withoutYield.projectedNetWorth));
    expect(Number(withYield.yieldGrowth!.gain)).toBeGreaterThan(0);
  });

  it("con tendencia estable del resto, el total crece solo por el rendimiento", () => {
    const rest = series(1000000, 0);
    const now = (1000000 + 1000000).toFixed(4);
    const result = computeYieldForecast(rest, now, [cajita], TODAY)!;

    expect(result.trend).toBe("estable");
    expect(Number(result.projectedNetWorth)).toBeGreaterThan(2000000);
    expect(Number(result.yieldGrowth!.gain)).toBeGreaterThan(0);
  });

  it("con tendencia negativa fuerte del resto, la tendencia total sigue negativa y el rendimiento se suma", () => {
    const rest = series(5000000, -200000);
    const now = (Number(rest[rest.length - 1]!.netWorth) + 1000000).toFixed(4);
    const result = computeYieldForecast(rest, now, [cajita], TODAY)!;

    expect(result.trend).toBe("negativa");
    expect(Number(result.yieldGrowth!.gain)).toBeGreaterThan(0);
  });

  it("un CDT deja de crecer en su vencimiento, y la ganancia queda limitada", () => {
    const cdtShort = { balance: "1000000", annualRateEa: "0.10", maturityDate: "2026-03-20" };
    const cdtLong = { balance: "1000000", annualRateEa: "0.10", maturityDate: "2027-03-10" };
    const shortGain = Number(projectYieldBalance(cdtShort, TODAY, 30)) - 1000000;
    const longGain = Number(projectYieldBalance(cdtLong, TODAY, 30)) - 1000000;

    expect(shortGain).toBeGreaterThan(0);
    expect(shortGain).toBeLessThan(longGain);
    expect(projectYieldBalance({ ...cdtShort, maturityDate: "2026-03-01" }, TODAY, 30)).toBe("1000000.0000");
  });

  it("un CDT que empieza después del horizonte no crece", () => {
    const future = { balance: "1000000", annualRateEa: "0.10", startDate: "2026-06-01" };
    expect(projectYieldBalance(future, TODAY, 30)).toBe("1000000.0000");
  });
});

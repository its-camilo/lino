import { describe, expect, it } from "vitest";
import { accrue, compoundDays, dailyRate, growthDays, projectBalance } from "../accrual";
import { round, toFixed } from "../decimal";

const EA = "0.094";

describe("dailyRate", () => {
  it("es la raíz 365 de (1 + EA) menos uno", () => {
    const expected = Math.pow(1.094, 1 / 365) - 1;
    const actual = Number(toFixed(round(dailyRate(EA), 15), 15));
    expect(actual).toBeCloseTo(expected, 12);
  });

  it("tasa cero no genera interés", () => {
    expect(toFixed(round(dailyRate("0"), 15), 15)).toBe("0.000000000000000");
  });

  it("rechaza tasas negativas", () => {
    expect(() => dailyRate("-0.01")).toThrow("no puede ser negativa");
  });
});

describe("accrue: un día", () => {
  it("acumula el interés de un día sobre el saldo propio", () => {
    const result = accrue({ balance: "1000", annualRateEa: EA, lastAccruedOn: "2026-03-09", today: "2026-03-10" });
    expect(result).toEqual({
      balance: "1000.2462",
      interest: "0.2462",
      days: 1,
      lastAccruedOn: "2026-03-10",
      matured: false,
    });
  });
});

describe("accrue: días saltados", () => {
  it("acumula en interés compuesto todos los días faltantes", () => {
    const skipped = accrue({ balance: "1000000", annualRateEa: EA, lastAccruedOn: "2026-03-05", today: "2026-03-10" });
    expect(skipped.days).toBe(5);

    // Acumular día por día debe dar el mismo saldo que saltarse los días.
    let balance = "1000000";
    let last = "2026-03-05";
    for (const today of ["2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10"]) {
      const step = accrue({ balance, annualRateEa: EA, lastAccruedOn: last, today });
      balance = step.balance;
      last = step.lastAccruedOn;
    }
    expect(skipped.balance).toBe(balance);
    expect(Number(skipped.interest)).toBeGreaterThan(0);
  });
});

describe("accrue: vencimiento de CDT", () => {
  const cdt = { startDate: "2026-01-01", maturityDate: "2026-03-08" };

  it("acumula hasta el vencimiento inclusive y no acumula después aunque el job se haya saltado días", () => {
    // Último día acumulado: 5-mar. Se acumulan 6, 7 y 8 de marzo; el 8 es el vencimiento y sí cuenta.
    const result = accrue({ balance: "1000000", annualRateEa: EA, lastAccruedOn: "2026-03-05", today: "2026-03-20", ...cdt });
    expect(result.days).toBe(3);
    expect(result.matured).toBe(true);
    expect(result.lastAccruedOn).toBe("2026-03-20");

    const after = accrue({ balance: result.balance, annualRateEa: EA, lastAccruedOn: result.lastAccruedOn, today: "2026-03-25", ...cdt });
    expect(after.days).toBe(0);
    expect(after.balance).toBe(result.balance);
  });

  it("el día del vencimiento acumula ese último día", () => {
    const result = accrue({ balance: "1000000", annualRateEa: EA, lastAccruedOn: "2026-03-07", today: "2026-03-08", ...cdt });
    expect(result.days).toBe(1);
    expect(result.matured).toBe(true);
  });

  it("un CDT acumula exactamente los días de su plazo", () => {
    // Inicio 1-ene, vencimiento 8-mar: 66 días de interés (2-ene a 8-mar).
    const total = accrue({ balance: "1000000", annualRateEa: EA, lastAccruedOn: "2025-12-31", today: "2026-03-20", ...cdt });
    expect(total.days).toBe(66);
  });

  it("un CDT creado el día de su inicio acumula desde el día siguiente", () => {
    // Inicio y último día acumulado: 1-ene. Vencimiento 11-ene: 10 días (2 a 11 de enero).
    const result = accrue({
      balance: "1000000",
      annualRateEa: EA,
      lastAccruedOn: "2027-01-01",
      today: "2027-01-11",
      startDate: "2027-01-01",
      maturityDate: "2027-01-11",
    });
    expect(result.days).toBe(10);
    expect(result.matured).toBe(true);
  });

  it("con saldo al 1-ene y vencimiento el 15-ene, acumula 14 días", () => {
    const result = accrue({
      balance: "1000000",
      annualRateEa: EA,
      lastAccruedOn: "2027-01-01",
      today: "2027-01-20",
      startDate: "2026-12-01",
      maturityDate: "2027-01-15",
    });
    expect(result.days).toBe(14);
  });

  it("no acumula antes del inicio", () => {
    const result = accrue({
      balance: "1000000",
      annualRateEa: EA,
      lastAccruedOn: "2025-12-20",
      today: "2025-12-31",
      startDate: "2026-01-01",
      maturityDate: "2026-03-08",
    });
    expect(result.days).toBe(0);
    expect(result.balance).toBe("1000000.0000");
    expect(result.matured).toBe(false);
  });
});

describe("accrue: idempotencia y fechas sin acumulación", () => {
  it("volver a correr el mismo día no acumula de nuevo", () => {
    const first = accrue({ balance: "1000", annualRateEa: EA, lastAccruedOn: "2026-03-09", today: "2026-03-10" });
    const second = accrue({ balance: first.balance, annualRateEa: EA, lastAccruedOn: first.lastAccruedOn, today: "2026-03-10" });
    expect(second.days).toBe(0);
    expect(second.balance).toBe(first.balance);
    expect(second.interest).toBe("0.0000");
  });

  it("una fecha anterior a la última acumulada no acumula", () => {
    const result = accrue({ balance: "1000", annualRateEa: EA, lastAccruedOn: "2026-03-10", today: "2026-03-09" });
    expect(result.days).toBe(0);
    expect(result.lastAccruedOn).toBe("2026-03-10");
  });

  it("la fecha de creación no acumula ese mismo día", () => {
    const result = accrue({ balance: "1000", annualRateEa: EA, lastAccruedOn: "2026-03-10", today: "2026-03-10" });
    expect(result.days).toBe(0);
  });
});

describe("growthDays y proyección", () => {
  it("cuenta los días de crecimiento hasta el horizonte", () => {
    expect(growthDays({}, "2026-03-10", 30)).toBe(30);
  });

  it("un CDT crece hasta su vencimiento inclusive y deja de crecer después", () => {
    expect(growthDays({ maturityDate: "2026-03-12" }, "2026-03-10", 30)).toBe(2);
    expect(growthDays({ maturityDate: "2026-03-01" }, "2026-03-10", 30)).toBe(0);
  });

  it("un CDT que empieza después de hoy crece solo después de su inicio", () => {
    // El día de inicio no acumula: del 21-mar al 9-abr son 20 días.
    expect(growthDays({ startDate: "2026-03-20" }, "2026-03-10", 30)).toBe(20);
  });

  it("la proyección a un año se acerca al EA", () => {
    const projected = Number(projectBalance("1000", EA, 365));
    expect(projected).toBeGreaterThan(1093.9);
    expect(projected).toBeLessThan(1094.1);
  });

  it("compoundDays coincide con accrue para el mismo número de días", () => {
    const compound = compoundDays("500000", EA, 3);
    const accrued = accrue({ balance: "500000", annualRateEa: EA, lastAccruedOn: "2026-03-07", today: "2026-03-10" });
    expect(accrued.balance).toBe(compound.balance);
  });

  it("rechaza tasas negativas en el acumulado", () => {
    expect(() => accrue({ balance: "1000", annualRateEa: "-0.1", lastAccruedOn: "2026-03-09", today: "2026-03-10" })).toThrow();
  });
});

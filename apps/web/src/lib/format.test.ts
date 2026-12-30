import { describe, expect, it } from "vitest";
import {
  bogotaDay,
  fractionToPercentInput,
  formatDateOnly,
  formatMoney,
  formatNumber,
  formatPercent,
  normalizeDecimalInput,
  percentToFraction,
  trimDecimal,
} from "./format";

describe("formato de montos", () => {
  it("agrupa miles con punto y usa coma decimal", () => {
    expect(formatNumber("1234567.5", 2)).toBe("1.234.567,50");
    expect(formatMoney("1234567", "COP")).toBe("$ 1.234.567");
    expect(formatMoney("12.5", "USD")).toBe("US$ 12,50");
  });

  it("muestra el signo y el redondeo de es-CO", () => {
    expect(formatMoney("-1500.4", "COP")).toBe("-$ 1.500");
    expect(formatMoney("1500", "COP", { signed: true })).toBe("+$ 1.500");
    expect(formatMoney("0", "COP", { signed: true })).toBe("$ 0");
  });

  it("formatea porcentajes", () => {
    expect(formatPercent("3.2")).toBe("3,20 %");
    expect(formatPercent("-1.05", { signed: true })).toBe("-1,05 %");
    expect(formatPercent("0", { signed: true })).toBe("0,00 %");
    expect(formatPercent(null)).toBe("—");
  });
});

describe("fechas", () => {
  it("formatea fechas civiles sin zona horaria", () => {
    expect(formatDateOnly("2026-12-30")).toBe("30 dic 2026");
  });

  it("calcula el día de Bogotá para un instante UTC", () => {
    expect(bogotaDay("2026-12-31T04:00:00.000Z")).toBe("2026-12-30");
    expect(bogotaDay("2026-12-31T06:00:00.000Z")).toBe("2026-12-31");
  });
});

describe("tasas y decimales de formulario", () => {
  it("convierte porcentaje escrito a fracción", () => {
    expect(percentToFraction("10,5")).toBe("0.105000");
    expect(percentToFraction("4")).toBe("0.040000");
  });

  it("convierte fracción a porcentaje visible", () => {
    expect(fractionToPercentInput("0.105000")).toBe("10,5");
    expect(fractionToPercentInput("0.040000")).toBe("4");
  });

  it("normaliza entradas numéricas", () => {
    expect(normalizeDecimalInput(" 1 000,50 ")).toBe("1000.50");
    expect(normalizeDecimalInput("   ")).toBeNull();
    expect(trimDecimal("1000.0000")).toBe("1000");
  });
});

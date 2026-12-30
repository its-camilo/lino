import { describe, expect, it } from "vitest";
import { add, cmp, dec, div, MONEY_SCALE, mul, round, sub, toFixed } from "../decimal";

describe("dec y toFixed", () => {
  it("lee texto decimal sin perder dígitos", () => {
    expect(toFixed(dec("0.1"), 4)).toBe("0.1000");
    expect(toFixed(dec("-1234.5678"), 4)).toBe("-1234.5678");
    expect(toFixed(dec("42"), 2)).toBe("42.00");
  });

  it("rechaza texto que no es decimal", () => {
    expect(() => dec("1,5")).toThrow("Número decimal inválido");
    expect(() => dec("")).toThrow();
    expect(() => dec("1e3")).toThrow();
    expect(() => dec("--1")).toThrow();
  });

  it("evita el error de punto flotante", () => {
    expect(toFixed(add(dec("0.1"), dec("0.2")), 4)).toBe("0.3000");
  });
});

describe("round", () => {
  it("redondea medio hacia afuera de cero", () => {
    expect(toFixed(round(dec("2.5"), 0), 0)).toBe("3");
    expect(toFixed(round(dec("-2.5"), 0), 0)).toBe("-3");
    expect(toFixed(round(dec("0.00025"), 4), 4)).toBe("0.0003");
    expect(toFixed(round(dec("-0.00025"), 4), 4)).toBe("-0.0003");
  });

  it("no baja de escala por debajo del redondeo", () => {
    expect(toFixed(round(dec("0.12344"), 4), 4)).toBe("0.1234");
    expect(toFixed(round(dec("0.12346"), 4), 4)).toBe("0.1235");
  });

  it("no deja signo negativo en cero", () => {
    expect(toFixed(dec("-0.00001"), MONEY_SCALE)).toBe("0.0000");
  });
});

describe("aritmética", () => {
  it("suma y resta alineando escalas", () => {
    expect(toFixed(add(dec("1.5"), dec("2.25")), 2)).toBe("3.75");
    expect(toFixed(sub(dec("1"), dec("0.0001")), 4)).toBe("0.9999");
  });

  it("multiplica sumando escalas", () => {
    expect(toFixed(mul(dec("10"), dec("4000.5")), 4)).toBe("40005.0000");
  });

  it("divide con redondeo y rechaza el cero", () => {
    expect(toFixed(div(dec("1"), dec("3"), 4), 4)).toBe("0.3333");
    expect(toFixed(div(dec("2"), dec("3"), 4), 4)).toBe("0.6667");
    expect(toFixed(div(dec("-1"), dec("4"), 2), 2)).toBe("-0.25");
    expect(toFixed(div(dec("1"), dec("-4"), 2), 2)).toBe("-0.25");
    expect(() => div(dec("1"), dec("0"), 2)).toThrow("División entre cero");
  });

  it("compara valores de escalas distintas", () => {
    expect(cmp(dec("1.0"), dec("1"))).toBe(0);
    expect(cmp(dec("0.9999"), dec("1"))).toBe(-1);
    expect(cmp(dec("-2"), dec("-2.5"))).toBe(1);
  });
});

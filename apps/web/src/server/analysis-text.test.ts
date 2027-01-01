import { describe, expect, it } from "vitest";
import type { AttributionComponent } from "@lino/contracts";
import { buildVariationText, groupComponents } from "./analysis-text";

// Ejemplo del spec (6.4) con cifras: saldo inicial 38.750.000 COP, variación +1.240.000 (+3,2 %).
// 1,1 pp = 426.250; 0,9 pp = 348.750; 0,4 pp = 155.000; 0,6 pp = 232.500; 0,2 pp = 77.500.
const SPEC_COMPONENTS: AttributionComponent[] = [
  { label: "Nu", amount: "426250.0000", points: "1.10" },
  { label: "IBKR Portafolio A", amount: "348750.0000", points: "0.90" },
  { label: "la cajita Viaje", amount: "155000.0000", points: "0.40" },
  { label: "efecto cambiario", amount: "232500.0000", points: "0.60" },
  { label: "aportes y retiros netos", amount: "77500.0000", points: "0.20" },
];

describe("texto de la variación", () => {
  it("arma la frase del spec con cifras de ejemplo", () => {
    const text = buildVariationText({
      period: "1M",
      change: "1240000.0000",
      changePct: "3.20",
      nativeCurrency: "COP",
      components: SPEC_COMPONENTS,
    });
    expect(text).toBe(
      "En el último mes el total varió +3,2 % (+$ 1.240.000). De eso: +1,1 pp por Nu, +0,9 pp por IBKR Portafolio A, +0,4 pp por la cajita Viaje, +0,6 pp por efecto cambiario y +0,2 pp por aportes y retiros netos.",
    );
  });

  it("sin saldo inicial solo da montos", () => {
    const text = buildVariationText({
      period: "1S",
      change: "120000.0000",
      changePct: null,
      nativeCurrency: "COP",
      components: [{ label: "Nu", amount: "120000.0000", points: null }],
    });
    expect(text).toBe("En los últimos 7 días el total varió +$ 120.000. De eso: +$ 120.000 por Nu.");
  });

  it("con variación negativa usa el signo menos y no el más", () => {
    const text = buildVariationText({
      period: "YTD",
      change: "-500000.0000",
      changePct: "-1.29",
      nativeCurrency: "COP",
      components: [{ label: "IBKR", amount: "-500000.0000", points: "-1.29" }],
    });
    expect(text).toBe("En lo que va del año el total varió -1,3 % (-$ 500.000). De eso: -1,3 pp por IBKR.");
  });

  it("sin cambio dice que no varió", () => {
    const text = buildVariationText({
      period: "MTD",
      change: "0.0000",
      changePct: "0.00",
      nativeCurrency: "COP",
      components: [],
    });
    expect(text).toBe("En lo que va del mes el total no varió.");
  });

  it("no nombra componentes que se redondean a cero", () => {
    const text = buildVariationText({
      period: "1M",
      change: "1000000.0000",
      changePct: "2.00",
      nativeCurrency: "COP",
      components: [
        { label: "Nu", amount: "1000000.0000", points: "2.00" },
        { label: "Ruido", amount: "1.0000", points: "0.00" },
      ],
    });
    expect(text).toBe("En el último mes el total varió +2,0 % (+$ 1.000.000). De eso: +2,0 pp por Nu.");
  });
});

describe("agrupación de componentes", () => {
  it("deja cinco nombrados y suma el resto y el residuo en otros, sin perder el total", () => {
    const items = [
      { label: "A", amount: "700.0000" },
      { label: "B", amount: "-600.0000" },
      { label: "C", amount: "500.0000" },
      { label: "D", amount: "400.0000" },
      { label: "E", amount: "300.0000" },
      { label: "F", amount: "200.0000" },
      { label: "G", amount: "100.0000" },
    ];
    const groups = groupComponents(items, "3.0000", "10000.0000");
    expect(groups.map((group) => group.label)).toEqual(["A", "B", "C", "D", "E", "otros"]);
    // Otros = F (200) + G (100) + residuo (3).
    expect(groups[5]!.amount).toBe("303.0000");

    const total = groups.reduce((sum, group) => sum + Number(group.amount), 0);
    // Los componentes originales más el residuo suman 1.803 en este ejemplo.
    expect(total).toBeCloseTo(700 - 600 + 500 + 400 + 300 + 200 + 100 + 3, 4);
  });

  it("calcula los puntos sobre el saldo inicial y deja null si es cero", () => {
    const groups = groupComponents([{ label: "Nu", amount: "50000.0000" }], "0.0000", "1000000.0000");
    expect(groups[0]!.points).toBe("5.00");

    const noStart = groupComponents([{ label: "Nu", amount: "50000.0000" }], "0.0000", "0.0000");
    expect(noStart[0]!.points).toBeNull();
  });

  it("descarta componentes en cero", () => {
    const groups = groupComponents([{ label: "Nu", amount: "0.0000" }], "0.0000", "100.0000");
    expect(groups).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { RentaDraftResponse } from "@lino/contracts";
import { buildRentaCsv, csvCell } from "./renta-csv";

describe("csvCell", () => {
  it("neutraliza fórmulas que empiezan con =, +, - o @", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell("+1+1")).toBe("'+1+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-2+3")).toBe("'-2+3");
  });

  it("no altera montos numéricos, ni negativos", () => {
    expect(csvCell("-1234.5")).toBe("-1234.5");
    expect(csvCell("1500000")).toBe("1500000");
    expect(csvCell(-42)).toBe("-42");
  });

  it("escapa comillas, comas y saltos de línea", () => {
    expect(csvCell('di "hola", amigo')).toBe('"di ""hola"", amigo"');
    expect(csvCell("línea\nnueva")).toBe('"línea\nnueva"');
  });

  it("vacíos salen como celda vacía", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });
});

describe("buildRentaCsv", () => {
  const response: RentaDraftResponse = {
    year: 2026,
    resolutionRef: "Resolución DIAN 000238 del 15 de diciembre de 2025",
    uvtCop: "52374",
    nativeCurrency: "COP",
    inProgress: false,
    disclaimer: "Borrador de apoyo para revisar con un contador. Lino no presenta declaraciones ante la DIAN ni es asesoría tributaria definitiva.",
    obligation: {
      obligated: false,
      criteria: [
        {
          key: "ingresos",
          label: "Ingresos brutos",
          operator: ">=",
          thresholdUvt: 1400,
          thresholdCop: "73323600",
          valueCop: "1000000",
          valueUvt: "19.09",
          exceeded: false,
        },
      ],
    },
    draft: {
      year: 2026,
      uvtCop: "52374",
      complete: true,
      lines: [
        {
          code: "PAT-01",
          name: "Patrimonio bruto",
          amountCop: "1000000",
          amountUvt: "19.09",
          formula: "Suma de saldos",
          article: "ET art. 269",
          sourceIds: [],
        },
      ],
      balance: { amountCop: "-500", status: "a_favor" },
      patrimonialComparison: null,
      assumptions: ["=cuenta peligrosa"],
      disclaimer: "Aviso",
    },
    exogena: {
      rows: [
        {
          concept: "ingreso",
          counterparty: "+Empresa",
          taxCategory: "trabajo",
          accountId: null,
          accountName: "Nu",
          count: 2,
          amountCop: "1000000",
        },
      ],
      wealth: [],
    },
    movements: [],
    pendings: { openCount: 0, items: [] },
  };

  it("empieza con BOM, usa CRLF y escapa celdas de texto", () => {
    const csv = buildRentaCsv(response);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.includes("\r\n")).toBe(true);
    expect(csv).toContain("'=cuenta peligrosa");
    expect(csv).toContain("'+Empresa");
    expect(csv).toContain("Borrador de apoyo para revisar con un contador.");
  });

  it("no deja ninguna celda de texto que empiece con una fórmula", () => {
    const body = buildRentaCsv(response).replace(/^\uFEFF/, "");
    const cells = body.split(/\r\n|,/).map((cell) => cell.replace(/^"/, ""));
    for (const cell of cells) {
      if (/^-?\d+(\.\d+)?$/.test(cell) || cell === "") continue;
      expect(cell.startsWith("=") || cell.startsWith("+") || cell.startsWith("@")).toBe(false);
    }
  });
});

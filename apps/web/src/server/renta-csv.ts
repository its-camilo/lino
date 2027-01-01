import type { RentaDraftResponse } from "@lino/contracts";
import { EXOGENA_CONCEPT_LABELS, TAX_CATEGORY_LABELS, TAX_CRITERION_LABELS } from "@/lib/labels";

// CSV del borrador para el contador. UTF-8 con BOM para que Excel lo abra bien.

// Montos que genera Lino: número con signo opcional y punto decimal. No son fórmulas.
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
// Inicios que Excel y Sheets leen como fórmula o comando.
const FORMULA_START = /^[=+\-@\t\r]/;

type Cell = string | number | null | undefined;

// Escapa una celda. Un texto que empieza con =, +, -, @ o tabulador se neutraliza con una comilla simple.
export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (!PLAIN_NUMBER.test(text) && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(cells: readonly Cell[]): string {
  return cells.map(csvCell).join(",");
}

const BLANK: readonly Cell[] = [];

// Documento completo: obligación, borrador 210, comparación, supuestos, exógena propia y saldos al 31-dic.
export function buildRentaCsv(response: RentaDraftResponse): string {
  const { draft, obligation, exogena } = response;
  const rows: (readonly Cell[])[] = [
    ["Lino: borrador de apoyo para Renta", response.year],
    [response.disclaimer],
    ["Tabla de UVT", response.resolutionRef, response.uvtCop],
    BLANK,
    ["Obligación de declarar", obligation.obligated ? "Sí" : "No"],
    ["Criterio", "Umbral (UVT)", "Umbral (COP)", "Valor (COP)", "Valor (UVT)", "Cumple"],
    ...obligation.criteria.map((criterion) => [
      TAX_CRITERION_LABELS[criterion.key],
      criterion.thresholdUvt,
      criterion.thresholdCop,
      criterion.valueCop,
      criterion.valueUvt,
      criterion.exceeded ? "Sí" : "No",
    ]),
    BLANK,
    ["Borrador 210 (códigos internos del borrador, no son casillas oficiales)"],
    ["Código", "Concepto", "Monto (COP)", "Monto (UVT)", "Fórmula", "Artículo ET", "Fuentes (ids de movimiento o cuenta)"],
    ...draft.lines.map((line) => [
      line.code,
      line.name,
      line.amountCop,
      line.amountUvt,
      line.formula,
      line.article,
      line.sourceIds.join(" "),
    ]),
    ["Saldo", draft.balance.status === "a_favor" ? "Saldo a favor" : draft.balance.status === "a_pagar" ? "Saldo a pagar" : "Sin saldo", draft.balance.amountCop],
  ];

  if (draft.patrimonialComparison) {
    const comparison = draft.patrimonialComparison;
    rows.push(
      BLANK,
      ["Comparación patrimonial (ET arts. 236 a 239)"],
      ["Patrimonio líquido año anterior (COP)", comparison.previousNetCop],
      ["Patrimonio líquido (COP)", comparison.currentNetCop],
      ["Aumento (COP)", comparison.deltaCop],
      ["Rentas registradas (COP)", comparison.rentasCop],
      ["Sin justificar (COP)", comparison.unexplainedCop, comparison.alert ? "Alerta" : "Sin alerta"],
    );
  }

  rows.push(BLANK, ["Supuestos"], ...draft.assumptions.map((text) => [text]));

  rows.push(
    BLANK,
    ["Exógena propia"],
    ["Concepto", "Contraparte", "Categoría fiscal", "Cuenta", "Movimientos", "Monto (COP)"],
    ...exogena.rows.map((row) => [
      EXOGENA_CONCEPT_LABELS[row.concept],
      row.counterparty,
      row.taxCategory ? TAX_CATEGORY_LABELS[row.taxCategory] : "Sin categoría",
      row.accountName ?? "",
      row.count,
      row.amountCop,
    ]),
  );

  rows.push(
    BLANK,
    ["Saldos de cada cuenta al 31 de diciembre (o saldos actuales si el año sigue abierto)"],
    ["Cuenta", "Tipo", "Pasivo", "Saldo en moneda de la cuenta", "Moneda", "Valor (COP)", "Foto usada"],
    ...exogena.wealth.map((line) => [
      line.name,
      line.kind,
      line.isLiability ? "Sí" : "No",
      line.balanceLocal,
      line.currency,
      line.valueCop ?? "Sin TRM",
      line.snapshotDate ?? "Saldo actual",
    ]),
  );

  return `\uFEFF${rows.map(csvLine).join("\r\n")}\r\n`;
}

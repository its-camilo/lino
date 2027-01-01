import { describe, expect, it } from "vitest";
import {
  buildExogenaPropia,
  buildForm210Draft,
  computeArt241Tax,
  computeObligationMetrics,
  computeTaxObligation,
  detectTaxPendings,
  formatCop,
  type Form210Input,
  type TaxMetrics,
  type TaxTransaction,
  type TaxYearParams,
  type WealthPosition,
} from "../tax-210";

// Fuentes de las UVT: DIAN Res. 000193 de 2024 (2025) y Res. 000238 de 2025 (2026).
const TAX_2025: TaxYearParams = {
  year: 2025,
  uvtCop: "49799",
  wealthThresholdUvt: 4500,
  incomeThresholdUvt: 1400,
  cardThresholdUvt: 1400,
  purchasesThresholdUvt: 1400,
  depositsThresholdUvt: 1400,
  exemptDeductionsCapUvt: 1340,
  exemptDeductionsCapPct: "0.4000",
  occasionalGainRate: "0.1500",
  resolutionRef: "Resolución DIAN 000193 del 4 de diciembre de 2024",
};

const TAX_2026: TaxYearParams = {
  ...TAX_2025,
  year: 2026,
  uvtCop: "52374",
  resolutionRef: "Resolución DIAN 000238 del 15 de diciembre de 2025",
};

const ZERO_METRICS: TaxMetrics = {
  grossWealthCop: "0",
  incomeCop: "0",
  cardConsumptionCop: "0",
  purchasesCop: "0",
  depositsCop: "0",
};

// Cada criterio se prueba solo, con el valor exacto del tope y con un peso más.
function obligationWith(taxYear: TaxYearParams, key: keyof TaxMetrics, value: string) {
  return computeTaxObligation({ ...ZERO_METRICS, [key]: value }, taxYear);
}

function criterionOf(result: ReturnType<typeof computeTaxObligation>, key: string) {
  const found = result.criteria.find((item) => item.key === key);
  if (!found) throw new Error(`Falta el criterio ${key}`);
  return found;
}

describe("obligación de declarar", () => {
  // Montos del tope en pesos: 4.500, 1.400 UVT por el valor de la UVT de cada año.
  const cases: { key: keyof TaxMetrics; criterion: string; uvtThreshold: number; operator: ">" | ">=" }[] = [
    { key: "grossWealthCop", criterion: "patrimonio", uvtThreshold: 4500, operator: ">" },
    { key: "incomeCop", criterion: "ingresos", uvtThreshold: 1400, operator: ">=" },
    { key: "cardConsumptionCop", criterion: "consumos_tarjeta", uvtThreshold: 1400, operator: ">" },
    { key: "purchasesCop", criterion: "compras", uvtThreshold: 1400, operator: ">" },
    { key: "depositsCop", criterion: "consignaciones", uvtThreshold: 1400, operator: ">" },
  ];

  for (const taxYear of [TAX_2025, TAX_2026]) {
    for (const { key, criterion, uvtThreshold, operator } of cases) {
      const threshold = BigInt(uvtThreshold) * BigInt(taxYear.uvtCop);

      it(`${taxYear.year}: ${criterion} ${operator} ${uvtThreshold} UVT`, () => {
        const atLimit = obligationWith(taxYear, key, threshold.toString());
        const above = obligationWith(taxYear, key, (threshold + 1n).toString());
        const below = obligationWith(taxYear, key, (threshold - 1n).toString());

        expect(criterionOf(atLimit, criterion).exceeded).toBe(operator === ">=");
        expect(criterionOf(above, criterion).exceeded).toBe(true);
        expect(criterionOf(below, criterion).exceeded).toBe(false);
        expect(above.obligated).toBe(true);
        expect(below.obligated).toBe(false);
      });
    }
  }

  it("sin movimientos ni patrimonio no está obligado y reporta cinco criterios", () => {
    const result = computeTaxObligation(ZERO_METRICS, TAX_2026);
    expect(result.obligated).toBe(false);
    expect(result.criteria).toHaveLength(5);
    // 4.500 UVT × 52.374 = 235.683.000
    expect(criterionOf(result, "patrimonio").thresholdCop).toBe("235683000");
  });

  it("reporta el valor en COP y en UVT de cada criterio", () => {
    const result = computeTaxObligation({ ...ZERO_METRICS, incomeCop: "104748000" }, TAX_2026);
    const income = criterionOf(result, "ingresos");
    expect(income.valueCop).toBe("104748000");
    expect(income.valueUvt).toBe("2000.00");
    expect(income.thresholdCop).toBe("73323600");
  });
});

describe("tabla marginal del art. 241 ET", () => {
  // Valores calculados a mano con la UVT 2026 ($52.374). Se redondean a pesos.
  const cases: [string, string][] = [
    ["1090", "0"], // límite exacto del primer tramo: sin impuesto
    ["1500", "4079935"], // (1.500 − 1.090) × 19 %
    ["2000", "10474800"], // (2.000 − 1.700) × 28 % + 116 UVT
    ["5000", "56825790"], // (5.000 − 4.100) × 33 % + 788 UVT
    ["10000", "144630801"], // (10.000 − 8.670) × 35 % + 2.296 UVT
  ];

  it("tramos en UVT (UVT 2026)", () => {
    for (const [baseUvt, expected] of cases.slice(0, 5)) {
      const base = (BigInt(baseUvt) * 52374n).toString();
      expect(computeArt241Tax(base, "52374"), `base ${baseUvt} UVT`).toBe(expected);
    }
  });

  it("tramos altos: 20.000 UVT y 40.000 UVT", () => {
    // 20.000 UVT: (20.000 − 18.970) × 37 % + 5.901 = 6.282,1 UVT
    expect(computeArt241Tax((20000n * 52374n).toString(), "52374")).toBe("329018705");
    // 40.000 UVT: (40.000 − 31.000) × 39 % + 10.352 = 13.862 UVT
    expect(computeArt241Tax((40000n * 52374n).toString(), "52374")).toBe("726008388");
  });

  it("base negativa o cero no paga impuesto", () => {
    expect(computeArt241Tax("0", "52374")).toBe("0");
    expect(computeArt241Tax("-500000", "52374")).toBe("0");
  });
});

describe("borrador 210", () => {
  const BASE_INPUT: Omit<Form210Input, "transactions" | "wealth"> = {
    year: 2026,
    taxYear: TAX_2026,
    inProgress: false,
    wealthGaps: [],
    previousWealth: null,
  };

  const bank = (balance: string, rate: string | null = "1", rateDate: string | null = "2026-12-31"): WealthPosition => ({
    accountId: "cuenta-nu",
    name: "Nu",
    kind: "bank",
    currency: "COP",
    isLiability: false,
    balanceLocal: balance,
    rateToCop: rate,
    rateDate,
    snapshotDate: "2026-12-31",
  });

  const txn = (overrides: Partial<TaxTransaction> & Pick<TaxTransaction, "id" | "type">): TaxTransaction => ({
    amount: "0",
    currency: "COP",
    amountCop: null,
    date: "2026-03-01",
    description: "Movimiento",
    counterparty: "Empresa",
    taxCategory: null,
    fromAccountId: null,
    toAccountId: null,
    ...overrides,
  });

  const line = (draft: ReturnType<typeof buildForm210Draft>, code: string) => {
    const found = draft.lines.find((item) => item.code === code);
    if (!found) throw new Error(`Falta la línea ${code}`);
    return found;
  };

  it("valora una cuenta en USD con la TRM del 31-dic", () => {
    const usd: WealthPosition = {
      accountId: "cuenta-usd",
      name: "Wise USD",
      kind: "bank",
      currency: "USD",
      isLiability: false,
      balanceLocal: "1000.0000",
      rateToCop: "4000.000000000000",
      rateDate: "2026-12-31",
      snapshotDate: "2026-12-31",
    };
    const draft = buildForm210Draft({ ...BASE_INPUT, wealth: [usd], transactions: [] });
    expect(line(draft, "PAT-01").amountCop).toBe("4000000");
    expect(draft.complete).toBe(true);
  });

  it("deja el patrimonio incompleto si una cuenta no tiene TRM", () => {
    const usd: WealthPosition = { ...bank("500"), accountId: "x", name: "Wise USD", currency: "USD", rateToCop: null, rateDate: null };
    const draft = buildForm210Draft({ ...BASE_INPUT, wealth: [bank("1000000"), usd], transactions: [] });
    expect(draft.complete).toBe(false);
    expect(line(draft, "PAT-01").amountCop).toBe("1000000");
    expect(draft.assumptions.some((text) => text.includes("sin TRM"))).toBe(true);
  });

  it("separa deudas y calcula el patrimonio líquido", () => {
    const card: WealthPosition = {
      accountId: "tc",
      name: "Mastercard Gold",
      kind: "credit_card",
      currency: "COP",
      isLiability: true,
      balanceLocal: "300000",
      rateToCop: "1",
      rateDate: "2026-12-31",
      snapshotDate: "2026-12-31",
    };
    const draft = buildForm210Draft({ ...BASE_INPUT, wealth: [bank("1000000"), card], transactions: [] });
    expect(line(draft, "PAT-02").amountCop).toBe("300000");
    expect(line(draft, "PAT-03").amountCop).toBe("700000");
  });

  it("aplica el tope del art. 336: 40 % del ingreso neto frente a 1.340 UVT", () => {
    // 40 % de 100 M es 40 M, menos que 1.340 UVT (70.181.160): manda el 40 %.
    const bajo = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("0")],
      transactions: [
        txn({ id: "sal", type: "income", amountCop: "100000000", taxCategory: "trabajo", counterparty: "Empleador" }),
        txn({ id: "ded", type: "expense", amountCop: "50000000", taxCategory: "deduccion_exenta" }),
      ],
    });
    expect(line(bajo, "DED-02").amountCop).toBe("40000000");
    expect(line(bajo, "DED-03").amountCop).toBe("40000000");
    expect(line(bajo, "RLG-01").amountCop).toBe("60000000");

    // 40 % de 500 M es 200 M: manda el tope de 1.340 UVT (1.340 × 52.374 = 70.181.160).
    const alto = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("0")],
      transactions: [
        txn({ id: "sal", type: "income", amountCop: "500000000", taxCategory: "trabajo", counterparty: "Empleador" }),
        txn({ id: "ded", type: "expense", amountCop: "300000000", taxCategory: "deduccion_exenta" }),
      ],
    });
    expect(line(alto, "DED-02").amountCop).toBe("70181160");
    expect(line(alto, "DED-03").amountCop).toBe("70181160");
  });

  it("calcula impuesto de cédula general, ganancia ocasional y saldo con retenciones", () => {
    const draft = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("0")],
      transactions: [
        txn({ id: "sal", type: "income", amountCop: "100000000", taxCategory: "trabajo", counterparty: "Empleador" }),
        txn({ id: "go", type: "income", amountCop: "10000000", taxCategory: "ganancia_ocasional", counterparty: "Venta" }),
        txn({ id: "ret", type: "fee", amountCop: "1000000", taxCategory: "retencion_fuente" }),
      ],
    });
    // Base 100 M − 0 exentas = 100 M; 100.000.000 / 52.374 = 1.909,4 UVT → (1.909,4 − 1.700) × 28 % + 116 UVT.
    const impuesto = computeArt241Tax("100000000", "52374");
    expect(line(draft, "IMP-01").amountCop).toBe(impuesto);
    expect(line(draft, "GO-02").amountCop).toBe("1500000");
    expect(line(draft, "RET-01").amountCop).toBe("1000000");
    expect(draft.balance.amountCop).toBe(String(Number(impuesto) + 1500000 - 1000000));
    expect(draft.balance.status).toBe("a_pagar");
  });

  it("marca a favor cuando las retenciones superan el impuesto", () => {
    const draft = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("0")],
      transactions: [txn({ id: "ret", type: "fee", amountCop: "500000", taxCategory: "retencion_fuente" })],
    });
    expect(draft.balance.status).toBe("a_favor");
    expect(draft.balance.amountCop).toBe("-500000");
  });

  it("trata un rendimiento sin categoría como renta de capital y lo declara en supuestos", () => {
    const draft = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("0")],
      transactions: [txn({ id: "cdt", type: "yield", amountCop: "2000000", counterparty: null })],
    });
    expect(line(draft, "ING-02").amountCop).toBe("2000000");
    expect(line(draft, "ING-02").sourceIds).toEqual(["cdt"]);
    expect(draft.assumptions.some((text) => text.includes("rendimiento(s) sin categoría"))).toBe(true);
  });

  it("no mete en la cédula los ingresos sin categoría y lo avisa", () => {
    const draft = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("0")],
      transactions: [txn({ id: "i", type: "income", amountCop: "3000000" })],
    });
    expect(line(draft, "ING-01").amountCop).toBe("0");
    expect(draft.assumptions.some((text) => text.includes("sin categoría fiscal"))).toBe(true);
  });

  it("alerta de comparación patrimonial cuando el aumento supera las rentas registradas", () => {
    const previous = [bank("10000000", "1", "2025-12-31")];
    const draft = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("50000000")],
      previousWealth: previous,
      transactions: [txn({ id: "sal", type: "income", amountCop: "20000000", taxCategory: "trabajo" })],
    });
    expect(draft.patrimonialComparison).not.toBeNull();
    expect(draft.patrimonialComparison?.deltaCop).toBe("40000000");
    expect(draft.patrimonialComparison?.rentasCop).toBe("20000000");
    expect(draft.patrimonialComparison?.unexplainedCop).toBe("20000000");
    expect(draft.patrimonialComparison?.alert).toBe(true);
  });

  it("sin alerta cuando las rentas explican el aumento", () => {
    const draft = buildForm210Draft({
      ...BASE_INPUT,
      wealth: [bank("50000000")],
      previousWealth: [bank("10000000", "1", "2025-12-31")],
      transactions: [txn({ id: "sal", type: "income", amountCop: "45000000", taxCategory: "trabajo" })],
    });
    expect(draft.patrimonialComparison?.unexplainedCop).toBe("-5000000");
    expect(draft.patrimonialComparison?.alert).toBe(false);
  });

  it("incluye el aviso fijo y los supuestos", () => {
    const draft = buildForm210Draft({ ...BASE_INPUT, wealth: [bank("0")], transactions: [] });
    expect(draft.disclaimer).toBe(
      "Borrador de apoyo para revisar con un contador. Lino no presenta declaraciones ante la DIAN ni es asesoría tributaria definitiva.",
    );
    expect(draft.assumptions.length).toBeGreaterThan(0);
  });
});

describe("exógena propia", () => {
  it("agrupa por concepto, contraparte, categoría y cuenta", () => {
    const accounts = [
      { id: "nu", name: "Nu", kind: "bank" as const, currency: "COP" as const, isLiability: false },
      { id: "cdt", name: "CDT Nu", kind: "cdt" as const, currency: "COP" as const, isLiability: false },
      { id: "tc", name: "Mastercard", kind: "credit_card" as const, currency: "COP" as const, isLiability: true },
    ];
    const base = { currency: "COP" as const, amount: "0", date: "2026-05-01", description: "x", fromAccountId: null, toAccountId: null };
    const transactions: TaxTransaction[] = [
      { ...base, id: "1", type: "income", amountCop: "1000000", counterparty: "Empresa", taxCategory: "trabajo", toAccountId: "nu" },
      { ...base, id: "2", type: "income", amountCop: "500000", counterparty: "Empresa", taxCategory: "trabajo", toAccountId: "nu" },
      { ...base, id: "3", type: "yield", amountCop: "80000", counterparty: null, taxCategory: null, toAccountId: "cdt" },
      { ...base, id: "4", type: "expense", amountCop: "150000", counterparty: "Éxito", taxCategory: null, fromAccountId: "tc" },
      { ...base, id: "5", type: "transfer", amountCop: "300000", counterparty: null, taxCategory: null, fromAccountId: "nu", toAccountId: "cdt" },
    ];

    const rows = buildExogenaPropia(transactions, accounts);
    expect(rows.map((row) => [row.concept, row.counterparty, row.count, row.amountCop])).toEqual([
      ["ingreso", "Empresa", 2, "1500000"],
      ["rendimiento", "Sin contraparte", 1, "80000"],
      // Transferencia a un CDT (cuenta financiera): cuenta como consignación.
      ["consignacion", "Sin contraparte", 1, "300000"],
      ["consumo_tarjeta", "Éxito", 1, "150000"],
    ]);
    expect(rows[0]?.accountName).toBe("Nu");
  });
});

describe("detección de pendientes", () => {
  const base: Omit<TaxTransaction, "id" | "type"> = {
    amount: "100000",
    currency: "COP",
    amountCop: "100000",
    date: "2026-03-12",
    description: "Ok",
    counterparty: "Empresa",
    taxCategory: "trabajo",
    fromAccountId: null,
    toAccountId: "nu",
  };

  const input = (overrides: Partial<Parameters<typeof detectTaxPendings>[0]> = {}) => ({
    year: 2026,
    uvtCop: "52374",
    transactions: [] as TaxTransaction[],
    accounts: [{ id: "nu", name: "Nu", kind: "bank" as const, currency: "COP" as const, isLiability: false }],
    wealth: [] as WealthPosition[],
    unexplainedCop: null,
    ...overrides,
  });

  it("sin problemas no genera pendientes", () => {
    expect(detectTaxPendings(input({ transactions: [{ ...base, id: "ok", type: "income" }] }))).toEqual([]);
  });

  it("genera candidatos idempotentes para cada regla", () => {
    const transactions: TaxTransaction[] = [
      { ...base, id: "ing", type: "income", counterparty: null, taxCategory: null, description: null },
      { ...base, id: "rend", type: "yield", taxCategory: null, description: "CDT", toAccountId: "cdt" },
      { ...base, id: "tr", type: "transfer", fromAccountId: "nu", toAccountId: null, taxCategory: null, counterparty: null },
    ];
    const accounts = [
      { id: "cdt", name: "CDT Nu 180 días", kind: "cdt" as const, currency: "COP" as const, isLiability: false },
    ];
    const wealth: WealthPosition[] = [
      {
        accountId: "usd",
        name: "Wise USD",
        kind: "bank",
        currency: "USD",
        isLiability: false,
        balanceLocal: "100",
        rateToCop: "4000",
        rateDate: "2026-12-30",
        snapshotDate: "2026-12-31",
      },
    ];

    const candidates = detectTaxPendings(
      input({ transactions, accounts, wealth, unexplainedCop: String(11 * 52374) }),
    );
    const kinds = candidates.map((item) => item.kind).sort();
    expect(kinds).toEqual([
      "cdt_withholding",
      "fx_rate_31dic",
      "income_counterparty",
      "missing_description",
      "missing_tax_category",
      "missing_tax_category",
      "patrimonial_gap",
      "transfer_one_side",
    ]);
    const keys = candidates.map((item) => item.ruleKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(detectTaxPendings(input({ transactions, accounts, wealth, unexplainedCop: String(11 * 52374) }))).toEqual(candidates);
    expect(candidates.find((item) => item.kind === "patrimonial_gap")?.question).toContain("$");
  });

  it("no genera pendiente de patrimonio por diferencias de hasta 10 UVT", () => {
    const candidates = detectTaxPendings(input({ unexplainedCop: String(10 * 52374) }));
    expect(candidates.some((item) => item.kind === "patrimonial_gap")).toBe(false);
  });
});

describe("métricas de la obligación", () => {
  it("separa ingresos, consumos con tarjeta, compras y consignaciones", () => {
    const accounts = [
      { id: "nu", name: "Nu", kind: "bank" as const, currency: "COP" as const, isLiability: false },
      { id: "cdt", name: "CDT", kind: "cdt" as const, currency: "COP" as const, isLiability: false },
      { id: "tc", name: "Tarjeta", kind: "credit_card" as const, currency: "COP" as const, isLiability: true },
    ];
    const base = { currency: "COP" as const, amount: "0", date: "2026-02-10", description: "x", counterparty: null, taxCategory: null };
    const transactions: TaxTransaction[] = [
      { ...base, id: "ing", type: "income", amountCop: "500000", fromAccountId: null, toAccountId: "nu" },
      { ...base, id: "tc", type: "expense", amountCop: "200000", fromAccountId: "tc", toAccountId: null },
      { ...base, id: "gasto", type: "expense", amountCop: "100000", fromAccountId: "nu", toAccountId: null },
      { ...base, id: "trf", type: "transfer", amountCop: "300000", fromAccountId: "nu", toAccountId: "cdt" },
    ];

    const metrics = computeObligationMetrics("9000000", transactions, accounts);
    expect(metrics).toEqual({
      grossWealthCop: "9000000",
      incomeCop: "500000",
      cardConsumptionCop: "200000",
      purchasesCop: "300000",
      depositsCop: "800000",
    });
  });
});

describe("formato de pesos", () => {
  it("agrupa miles con punto y respeta el signo", () => {
    expect(formatCop("1234567.0000")).toBe("$1.234.567");
    expect(formatCop("-4500")).toBe("-$4.500");
    expect(formatCop("0")).toBe("$0");
  });
});


// Motor tributario del módulo Renta: obligación, tabla del art. 241, borrador 210, exógena propia
// y pendientes. Es puro: no toca la base de datos. Todo el dinero va en Dec, nunca en number.
import {
  type AccountKind,
  type CurrencyCode,
  type ExogenaConcept,
  type ExogenaRow,
  type Form210Draft,
  type Form210Line,
  type PatrimonialComparison,
  RENTA_DISCLAIMER,
  type TaxCategory,
  type TaxCriterion,
  type TaxObligation,
  type TaxPendingKind,
  type TaxWealthLine,
  type TransactionType,
} from "@lino/contracts";
import { add, cmp, dec, type Dec, div, MONEY_SCALE, mul, round, sub, toFixed } from "./decimal";

// Parámetros de un año gravable, tal como los guarda la tabla tax_years.
export interface TaxYearParams {
  year: number;
  uvtCop: string;
  wealthThresholdUvt: number;
  incomeThresholdUvt: number;
  cardThresholdUvt: number;
  purchasesThresholdUvt: number;
  depositsThresholdUvt: number;
  exemptDeductionsCapUvt: number;
  // Fracciones: "0.4000" equivale al 40 %.
  exemptDeductionsCapPct: string;
  occasionalGainRate: string;
  resolutionRef: string;
}

// Movimiento ya preparado para Renta. amountCop viene convertido por quien llama (null si no hubo TRM).
export interface TaxTransaction {
  id: string;
  type: TransactionType;
  amount: string;
  currency: CurrencyCode;
  amountCop: string | null;
  // Día civil de Bogotá, YYYY-MM-DD.
  date: string;
  description: string | null;
  counterparty: string | null;
  taxCategory: TaxCategory | null;
  fromAccountId: string | null;
  toAccountId: string | null;
}

export interface TaxAccount {
  id: string;
  name: string;
  kind: AccountKind;
  currency: CurrencyCode;
  isLiability: boolean;
}

// Saldo de una cuenta en una fecha. Para pasivos, balanceLocal es la deuda en positivo.
export interface WealthPosition {
  accountId: string;
  name: string;
  kind: AccountKind;
  currency: CurrencyCode;
  isLiability: boolean;
  balanceLocal: string;
  // TRM a COP y la fecha de esa tasa. Null si no hay ninguna.
  rateToCop: string | null;
  rateDate: string | null;
  // Fecha de la foto de saldos usada. Null si el saldo es el actual.
  snapshotDate: string | null;
}

export interface Form210Input {
  year: number;
  taxYear: TaxYearParams;
  // Año sin cerrar: el patrimonio usa saldos actuales.
  inProgress: boolean;
  wealth: WealthPosition[];
  // Nombres de cuentas que existían al 31-dic pero no tienen foto. No entran en el patrimonio.
  wealthGaps: string[];
  // Patrimonio al 31-dic del año anterior. Null si no hay fotos de ese año.
  previousWealth: WealthPosition[] | null;
  transactions: TaxTransaction[];
}

export interface TaxMetrics {
  grossWealthCop: string;
  incomeCop: string;
  cardConsumptionCop: string;
  purchasesCop: string;
  depositsCop: string;
}

// Cuentas que reciben dinero de fuentes financieras. Sus entradas cuentan como consignaciones.
const FINANCIAL_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>([
  "bank",
  "cdt",
  "cajita",
  "broker",
  "portfolio",
  "crypto",
  "virtual",
]);

// Art. 241 ET (Ley 2010 de 2019, art. 34). Cada tramo aplica sobre la base en UVT que supera su límite inferior.
const ART_241: readonly { lower: string; rate: string; fixed: string }[] = [
  { lower: "1090", rate: "0.19", fixed: "0" },
  { lower: "1700", rate: "0.28", fixed: "116" },
  { lower: "4100", rate: "0.33", fixed: "788" },
  { lower: "8670", rate: "0.35", fixed: "2296" },
  { lower: "18970", rate: "0.37", fixed: "5901" },
  { lower: "31000", rate: "0.39", fixed: "10352" },
];

// Decimales con que se guardan los valores intermedios. Solo se redondea a pesos al final de cada línea.
const INTERMEDIATE_SCALE = 4;
const PERIOD_SCALE = 2;
const PATRIMONIAL_TOLERANCE_UVT = 10;
const ZERO = dec("0");

// Pesos enteros, como en el formulario.
function pesos(value: Dec): string {
  return toFixed(round(value, 0), 0);
}

function minDec(a: Dec, b: Dec): Dec {
  return cmp(a, b) <= 0 ? a : b;
}

function maxDec(a: Dec, b: Dec): Dec {
  return cmp(a, b) >= 0 ? a : b;
}

// Separador de miles es-CO: 1234567 → 1.234.567.
function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

// Monto en pesos para textos de la UI y de las preguntas de pendientes: $1.234.567.
export function formatCop(value: string): string {
  const whole = pesos(dec(value));
  const negative = whole.startsWith("-");
  return `${negative ? "-" : ""}$${groupThousands(negative ? whole.slice(1) : whole)}`;
}

// Monto de un movimiento en su moneda: COP con formato; otras monedas, con su código.
export function formatTaxAmount(amount: string, currency: CurrencyCode): string {
  if (currency === "COP") return formatCop(amount);
  return `${currency} ${toFixed(round(dec(amount), 2), 2)}`;
}

// Obligación de declarar (ET art. 592 y 594-3; DUR 1625 de 2016, art. 1.6.1.13.2.7). Basta un criterio cumplido.
export function computeTaxObligation(metrics: TaxMetrics, taxYear: TaxYearParams): TaxObligation {
  const uvt = dec(taxYear.uvtCop);
  const criterion = (
    key: TaxCriterion["key"],
    label: string,
    operator: TaxCriterion["operator"],
    thresholdUvt: number,
    valueCop: string,
  ): TaxCriterion => {
    const thresholdCop = mul(uvt, dec(String(thresholdUvt)));
    const value = dec(valueCop);
    const order = cmp(value, thresholdCop);
    const exceeded = operator === ">" ? order > 0 : order >= 0;
    return {
      key,
      label,
      operator,
      thresholdUvt,
      thresholdCop: pesos(thresholdCop),
      valueCop: pesos(value),
      valueUvt: toFixed(div(value, uvt, PERIOD_SCALE), PERIOD_SCALE),
      exceeded,
    };
  };

  const criteria = [
    criterion("patrimonio", "Patrimonio bruto al 31 de diciembre", ">", taxYear.wealthThresholdUvt, metrics.grossWealthCop),
    criterion("ingresos", "Ingresos brutos", ">=", taxYear.incomeThresholdUvt, metrics.incomeCop),
    criterion("consumos_tarjeta", "Consumos con tarjeta de crédito", ">", taxYear.cardThresholdUvt, metrics.cardConsumptionCop),
    criterion("compras", "Compras y consumos totales", ">", taxYear.purchasesThresholdUvt, metrics.purchasesCop),
    criterion(
      "consignaciones",
      "Consignaciones, depósitos o inversiones financieras",
      ">",
      taxYear.depositsThresholdUvt,
      metrics.depositsCop,
    ),
  ];
  return { obligated: criteria.some((item) => item.exceeded), criteria };
}

// Métricas de la obligación a partir de los movimientos del año y del patrimonio bruto al 31-dic.
export function computeObligationMetrics(
  grossWealthCop: string,
  transactions: readonly TaxTransaction[],
  accounts: readonly TaxAccount[],
): TaxMetrics {
  const kindOf = new Map(accounts.map((account) => [account.id, account.kind]));
  let income = ZERO;
  let card = ZERO;
  let purchases = ZERO;
  let deposits = ZERO;

  for (const txn of transactions) {
    if (txn.amountCop === null) continue;
    const amount = dec(txn.amountCop);
    const to = txn.toAccountId ? kindOf.get(txn.toAccountId) : undefined;
    const from = txn.fromAccountId ? kindOf.get(txn.fromAccountId) : undefined;

    if (txn.type === "income" || txn.type === "yield") income = add(income, amount);
    if (txn.type === "expense" || txn.type === "fee") {
      purchases = add(purchases, amount);
      if (from === "credit_card") card = add(card, amount);
    }
    const inflow = txn.type === "income" || txn.type === "yield" || txn.type === "transfer";
    if (inflow && to !== undefined && FINANCIAL_KINDS.has(to)) deposits = add(deposits, amount);
  }

  return {
    grossWealthCop,
    incomeCop: pesos(income),
    cardConsumptionCop: pesos(card),
    purchasesCop: pesos(purchases),
    depositsCop: pesos(deposits),
  };
}

// Impuesto de la cédula general con la tabla marginal del art. 241 ET. Resultado en pesos enteros.
export function computeArt241Tax(taxableBaseCop: string, uvtCop: string): string {
  const uvt = dec(uvtCop);
  const base = div(dec(taxableBaseCop), uvt, INTERMEDIATE_SCALE);
  let tier: (typeof ART_241)[number] | undefined;
  for (const candidate of ART_241) {
    if (cmp(base, dec(candidate.lower)) > 0) tier = candidate;
  }
  if (!tier) return "0";

  const taxUvt = add(mul(sub(base, dec(tier.lower)), dec(tier.rate)), dec(tier.fixed));
  return pesos(mul(taxUvt, uvt));
}

interface ValuedWealth {
  grossCop: Dec;
  debtCop: Dec;
  netCop: Dec;
  unvalued: WealthPosition[];
}

// Suma el patrimonio en COP. Una posición sin TRM queda fuera y se reporta aparte.
function valueWealth(positions: readonly WealthPosition[]): ValuedWealth {
  let gross = ZERO;
  let debt = ZERO;
  const unvalued: WealthPosition[] = [];

  for (const position of positions) {
    if (position.rateToCop === null) {
      unvalued.push(position);
      continue;
    }
    const valueCop = round(mul(dec(position.balanceLocal), dec(position.rateToCop)), MONEY_SCALE);
    if (position.isLiability) debt = add(debt, valueCop);
    else gross = add(gross, valueCop);
  }

  return { grossCop: gross, debtCop: debt, netCop: sub(gross, debt), unvalued };
}

// Bucket por categoría fiscal. Las de ingreso solo cuentan entradas (ingreso o rendimiento).
type Bucket = { total: Dec; ids: string[] };
const INFLOW_ONLY: ReadonlySet<TaxCategory> = new Set<TaxCategory>([
  "trabajo",
  "capital",
  "no_laboral",
  "ganancia_ocasional",
  "ingreso_no_constitutivo",
  "no_gravado",
]);

function emptyBuckets(): Record<TaxCategory, Bucket> {
  const bucket = (): Bucket => ({ total: ZERO, ids: [] });
  return {
    trabajo: bucket(),
    capital: bucket(),
    no_laboral: bucket(),
    ganancia_ocasional: bucket(),
    deduccion_exenta: bucket(),
    retencion_fuente: bucket(),
    ingreso_no_constitutivo: bucket(),
    no_gravado: bucket(),
  };
}

interface Classified {
  buckets: Record<TaxCategory, Bucket>;
  unclassifiedIncome: { count: number; total: Dec };
  defaultedYields: number;
  noAmountCop: number;
}

// Reparte cada movimiento en su categoría. Los rendimientos sin categoría van a capital por defecto.
function classify(transactions: readonly TaxTransaction[]): Classified {
  const buckets = emptyBuckets();
  const unclassifiedIncome = { count: 0, total: ZERO };
  let defaultedYields = 0;
  let noAmountCop = 0;

  for (const txn of transactions) {
    if (txn.type === "valuation_adjustment") continue;
    if (txn.amountCop === null) {
      noAmountCop += 1;
      continue;
    }
    const amount = dec(txn.amountCop);

    let category = txn.taxCategory;
    if (category === null) {
      if (txn.type === "yield") {
        category = "capital";
        defaultedYields += 1;
      } else {
        if (txn.type === "income") {
          unclassifiedIncome.count += 1;
          unclassifiedIncome.total = add(unclassifiedIncome.total, amount);
        }
        continue;
      }
    }

    if (INFLOW_ONLY.has(category) && txn.type !== "income" && txn.type !== "yield") continue;
    const bucket = buckets[category];
    bucket.total = add(bucket.total, amount);
    bucket.ids.push(txn.id);
  }

  return { buckets, unclassifiedIncome, defaultedYields, noAmountCop };
}

// Texto corto de un porcentaje guardado como fracción: "0.1500" → "15".
function percentLabel(fraction: string): string {
  const text = toFixed(round(mul(dec(fraction), dec("100")), 2), 2);
  return text.replace(/\.?0+$/, "");
}

// Borrador 210 del año: patrimonio, cédulas, exenciones con tope, impuesto y saldo, comparación patrimonial y supuestos.
export function buildForm210Draft(input: Form210Input): Form210Draft {
  const { taxYear, year } = input;
  const uvt = dec(taxYear.uvtCop);
  const yearEnd = `${year}-12-31`;
  const current = valueWealth(input.wealth);
  const previous = input.previousWealth ? valueWealth(input.previousWealth) : null;
  const classified = classify(input.transactions);
  const { buckets } = classified;

  const trabajo = buckets.trabajo.total;
  const capital = buckets.capital.total;
  const noLaboral = buckets.no_laboral.total;
  const incrngo = buckets.ingreso_no_constitutivo.total;
  const exentas = buckets.deduccion_exenta.total;
  const ganancias = buckets.ganancia_ocasional.total;
  const retenciones = buckets.retencion_fuente.total;
  const noGravado = buckets.no_gravado.total;

  const ingresoNeto = maxDec(ZERO, sub(add(add(trabajo, capital), noLaboral), incrngo));
  const limitePct = mul(dec(taxYear.exemptDeductionsCapPct), ingresoNeto);
  const limiteUvt = mul(uvt, dec(String(taxYear.exemptDeductionsCapUvt)));
  const limite = minDec(limitePct, limiteUvt);
  const aceptadas = minDec(exentas, limite);
  const rentaLiquida = maxDec(ZERO, sub(ingresoNeto, aceptadas));
  const impuestoGeneral = computeArt241Tax(pesos(rentaLiquida), taxYear.uvtCop);
  const impuestoGanancias = mul(ganancias, dec(taxYear.occasionalGainRate));
  const impuestoTotal = add(dec(impuestoGeneral), impuestoGanancias);
  const saldo = sub(impuestoTotal, retenciones);

  const allWealthIds = input.wealth.map((position) => position.accountId);
  const line = (
    code: string,
    name: string,
    amount: Dec,
    formula: string,
    article: string,
    sourceIds: string[],
  ): Form210Line => ({
    code,
    name,
    amountCop: pesos(amount),
    amountUvt: toFixed(div(amount, uvt, PERIOD_SCALE), PERIOD_SCALE),
    formula,
    article,
    sourceIds,
  });

  const lines: Form210Line[] = [
    line("PAT-01", "Patrimonio bruto al 31 de diciembre", current.grossCop, "Suma de saldos de activos × TRM del 31-dic", "ET art. 269", allWealthIds),
    line("PAT-02", "Deudas al 31 de diciembre", current.debtCop, "Suma de saldos de pasivos × TRM del 31-dic", "ET art. 269", allWealthIds),
    line("PAT-03", "Patrimonio líquido", current.netCop, "PAT-01 − PAT-02", "ET art. 269", allWealthIds),
    line("ING-01", "Ingresos de trabajo", trabajo, "Entradas con categoría trabajo", "ET art. 336 (cédula general)", buckets.trabajo.ids),
    line("ING-02", "Rentas de capital (incluye rendimientos)", capital, "Entradas con categoría capital, y rendimientos sin categoría", "ET art. 336 (cédula general)", buckets.capital.ids),
    line("ING-03", "Ingresos no laborales", noLaboral, "Entradas con categoría no laboral", "ET art. 336 (cédula general)", buckets.no_laboral.ids),
    line("ING-04", "Ingresos no constitutivos de renta", incrngo, "Entradas con categoría ingreso no constitutivo", "ET art. 336 (cédula general)", buckets.ingreso_no_constitutivo.ids),
    line("ING-05", "Ingreso neto de la cédula general", ingresoNeto, "ING-01 + ING-02 + ING-03 − ING-04, sin negativos", "ET art. 336", [...buckets.trabajo.ids, ...buckets.capital.ids, ...buckets.no_laboral.ids]),
    line("DED-01", "Rentas exentas y deducciones registradas", exentas, "Entradas y salidas con categoría deducción o renta exenta", "ET art. 336", buckets.deduccion_exenta.ids),
    line("DED-02", "Límite de rentas exentas y deducciones", limite, `Menor entre ${percentLabel(taxYear.exemptDeductionsCapPct)} % del ING-05 y ${taxYear.exemptDeductionsCapUvt} UVT`, "ET art. 336", []),
    line("DED-03", "Rentas exentas y deducciones aceptadas", aceptadas, "Menor entre DED-01 y DED-02", "ET art. 336", []),
    line("RLG-01", "Renta líquida gravable de la cédula general", rentaLiquida, "ING-05 − DED-03, sin negativos", "ET art. 241", []),
    line("IMP-01", "Impuesto de la cédula general", dec(impuestoGeneral), "Tabla marginal sobre RLG-01 en UVT", "ET art. 241", []),
    line("GO-01", "Ganancias ocasionales netas", ganancias, "Entradas con categoría ganancia ocasional", "ET art. 314", buckets.ganancia_ocasional.ids),
    line("GO-02", "Impuesto sobre ganancias ocasionales", impuestoGanancias, `GO-01 × ${percentLabel(taxYear.occasionalGainRate)} %`, "ET art. 314", []),
    line("RET-01", "Retenciones en la fuente", retenciones, "Movimientos con categoría retención en la fuente", "ET art. 365 y siguientes", buckets.retencion_fuente.ids),
    line("TOT-01", "Impuesto total", impuestoTotal, "IMP-01 + GO-02", "ET art. 241 y art. 314", []),
    line("SAL-01", "Saldo a pagar (positivo) o a favor (negativo)", saldo, "TOT-01 − RET-01", "Formulario 210", []),
  ];

  let comparison: PatrimonialComparison | null = null;
  if (previous) {
    const delta = sub(current.netCop, previous.netCop);
    // Rentas para la comparación: ingresos clasificados, no constitutivos, no gravados, exentas y ganancias ocasionales.
    const rentas = add(add(add(add(add(add(trabajo, capital), noLaboral), incrngo), noGravado), exentas), ganancias);
    const unexplained = sub(delta, rentas);
    comparison = {
      previousNetCop: pesos(previous.netCop),
      currentNetCop: pesos(current.netCop),
      deltaCop: pesos(delta),
      rentasCop: pesos(rentas),
      unexplainedCop: pesos(unexplained),
      alert: cmp(unexplained, ZERO) > 0,
    };
  }

  const assumptions = buildAssumptions(input, current, previous, classified);
  const complete =
    current.unvalued.length === 0 &&
    input.wealthGaps.length === 0 &&
    classified.noAmountCop === 0 &&
    (previous === null || previous.unvalued.length === 0);

  return {
    year,
    uvtCop: taxYear.uvtCop,
    complete,
    lines,
    balance: {
      amountCop: pesos(saldo),
      status: cmp(saldo, ZERO) > 0 ? "a_pagar" : cmp(saldo, ZERO) < 0 ? "a_favor" : "sin_saldo",
    },
    patrimonialComparison: comparison,
    assumptions,
    disclaimer: RENTA_DISCLAIMER,
  };
}

// Supuestos explícitos del borrador. Cada uno dice qué dato faltó o qué criterio se usó.
function buildAssumptions(
  input: Form210Input,
  current: ValuedWealth,
  previous: ValuedWealth | null,
  classified: Classified,
): string[] {
  const { year, taxYear } = input;
  const yearEnd = `${year}-12-31`;
  const items: string[] = [
    `Cifras en pesos colombianos. Las cuentas en moneda extranjera se valoran a la TRM del 31 de diciembre de ${year} (ET art. 269).`,
  ];

  items.push(
    input.inProgress
      ? `Año en curso: el patrimonio usa los saldos actuales, no el cierre del 31 de diciembre de ${year}.`
      : `Patrimonio con la foto de saldos del 31 de diciembre de ${year} de cada cuenta.`,
  );

  for (const position of input.wealth) {
    if (!input.inProgress && position.snapshotDate !== null && position.snapshotDate !== yearEnd) {
      items.push(`La cuenta ${position.name} usa la foto del ${position.snapshotDate}, porque no hay foto del 31 de diciembre.`);
    }
    if (position.rateToCop === null) {
      items.push(`La cuenta ${position.name} está en ${position.currency} sin TRM. No entra en el patrimonio: el borrador queda incompleto.`);
    } else if (position.currency !== "COP" && position.rateDate !== yearEnd) {
      items.push(`La cuenta ${position.name} se valora con la TRM del ${position.rateDate ?? "día desconocido"}, porque no hay TRM del 31 de diciembre.`);
    }
  }

  if (input.wealthGaps.length > 0) {
    items.push(
      `${input.wealthGaps.length} cuenta(s) sin foto de saldos al 31 de diciembre no entran en el patrimonio: ${input.wealthGaps.join(", ")}.`,
    );
  }
  if (classified.noAmountCop > 0) {
    items.push(`${classified.noAmountCop} movimiento(s) en moneda extranjera sin TRM no entran en las cifras.`);
  }
  if (classified.unclassifiedIncome.count > 0) {
    items.push(
      `${classified.unclassifiedIncome.count} ingreso(s) sin categoría fiscal por ${formatCop(pesos(classified.unclassifiedIncome.total))} no entran en la cédula general hasta clasificarlos.`,
    );
  }
  if (classified.defaultedYields > 0) {
    items.push(`${classified.defaultedYields} rendimiento(s) sin categoría se tratan como rentas de capital.`);
  }

  items.push(
    `Límite de rentas exentas y deducciones: el menor entre ${percentLabel(taxYear.exemptDeductionsCapPct)} % del ingreso neto y ${taxYear.exemptDeductionsCapUvt} UVT (ET art. 336).`,
    `Ganancias ocasionales a ${percentLabel(taxYear.occasionalGainRate)} % sobre lo clasificado como ganancia ocasional (ET art. 314).`,
    "Consignaciones: cuentan ingresos, rendimientos y transferencias que entran a cuentas financieras. Confirma este criterio con tu contador.",
  );

  if (previous) {
    items.push(
      `Comparación patrimonial (ET arts. 236 a 239) contra el patrimonio líquido del 31 de diciembre de ${year - 1}. Las rentas para la comparación son los ingresos, rentas exentas y ganancias ocasionales registrados en Lino.`,
    );
    if (previous.unvalued.length > 0) {
      items.push("El patrimonio del año anterior tiene cuentas sin TRM: la comparación no es confiable.");
    }
  }

  items.push("Las cifras salen solo de lo registrado en Lino. Si faltan ingresos o cuentas fuera de Lino, el borrador no los incluye.");
  return items;
}

// Exógena propia: movimientos agrupados por concepto, contraparte, categoría y cuenta. Las transferencias a cuentas no financieras no entran.
const CONCEPT_ORDER: readonly ExogenaConcept[] = [
  "ingreso",
  "rendimiento",
  "retencion",
  "consignacion",
  "consumo_tarjeta",
  "pago_tarjeta",
  "compra",
];

interface Concept {
  concept: ExogenaConcept;
  accountId: string | null;
}

function conceptOf(txn: TaxTransaction, kindOf: (id: string | null) => AccountKind | undefined): Concept | null {
  if (txn.taxCategory === "retencion_fuente") {
    return { concept: "retencion", accountId: txn.toAccountId ?? txn.fromAccountId };
  }
  switch (txn.type) {
    case "income":
      return { concept: "ingreso", accountId: txn.toAccountId };
    case "yield":
      return { concept: "rendimiento", accountId: txn.toAccountId ?? txn.fromAccountId };
    case "expense":
    case "fee":
      if (txn.fromAccountId && kindOf(txn.fromAccountId) === "credit_card") {
        return { concept: "consumo_tarjeta", accountId: txn.fromAccountId };
      }
      return { concept: "compra", accountId: txn.fromAccountId ?? txn.toAccountId };
    case "transfer": {
      if (!txn.toAccountId) return null;
      const target = kindOf(txn.toAccountId);
      if (target === "credit_card") return { concept: "pago_tarjeta", accountId: txn.toAccountId };
      if (target !== undefined && FINANCIAL_KINDS.has(target)) return { concept: "consignacion", accountId: txn.toAccountId };
      return null;
    }
    default:
      return null;
  }
}

export function buildExogenaPropia(transactions: readonly TaxTransaction[], accounts: readonly TaxAccount[]): ExogenaRow[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const kindOf = (id: string | null) => (id ? byId.get(id)?.kind : undefined);
  const groups = new Map<string, { row: Omit<ExogenaRow, "amountCop" | "count">; total: Dec; count: number }>();

  for (const txn of transactions) {
    if (txn.amountCop === null) continue;
    const concept = conceptOf(txn, kindOf);
    if (concept === null) continue;

    const counterparty = txn.counterparty ?? "Sin contraparte";
    const key = JSON.stringify([concept.concept, counterparty, txn.taxCategory, concept.accountId]);
    const group = groups.get(key) ?? {
      row: {
        concept: concept.concept,
        counterparty,
        taxCategory: txn.taxCategory,
        accountId: concept.accountId,
        accountName: concept.accountId ? (byId.get(concept.accountId)?.name ?? null) : null,
      },
      total: ZERO,
      count: 0,
    };
    group.total = add(group.total, dec(txn.amountCop));
    group.count += 1;
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((group) => ({ ...group.row, count: group.count, amountCop: pesos(group.total) }))
    .sort(
      (a, b) =>
        CONCEPT_ORDER.indexOf(a.concept) - CONCEPT_ORDER.indexOf(b.concept) ||
        a.counterparty.localeCompare(b.counterparty, "es") ||
        cmp(dec(b.amountCop), dec(a.amountCop)),
    );
}

// Patrimonio de cada nodo al 31-dic, para cruzar con la exógena.
export function buildWealthLines(positions: readonly WealthPosition[]): TaxWealthLine[] {
  return positions.map((position) => ({
    accountId: position.accountId,
    name: position.name,
    kind: position.kind,
    isLiability: position.isLiability,
    balanceLocal: position.balanceLocal,
    currency: position.currency,
    valueCop:
      position.rateToCop === null
        ? null
        : pesos(round(mul(dec(position.balanceLocal), dec(position.rateToCop)), MONEY_SCALE)),
    snapshotDate: position.snapshotDate,
  }));
}

export interface PendingCandidate {
  taxYear: number;
  kind: TaxPendingKind;
  entityType: "transaction" | "account" | "tax_year";
  entityId: string;
  // Clave estable por regla. Con ella, el mismo pendiente no se crea dos veces.
  ruleKey: string;
  question: string;
}

export interface PendingInput {
  year: number;
  uvtCop: string;
  transactions: readonly TaxTransaction[];
  accounts: readonly TaxAccount[];
  wealth: readonly WealthPosition[];
  // Diferencia patrimonial sin justificar, o null si no hay año anterior con fotos.
  unexplainedCop: string | null;
}

// Reglas de Renta que producen pendientes. Devuelve los candidatos del año; quien llama los sincroniza.
export function detectTaxPendings(input: PendingInput): PendingCandidate[] {
  const { year } = input;
  const yearEnd = `${year}-12-31`;
  const candidates: PendingCandidate[] = [];
  const push = (item: Omit<PendingCandidate, "taxYear">) => candidates.push({ taxYear: year, ...item });

  for (const txn of input.transactions) {
    if (txn.type === "valuation_adjustment") continue;
    const label = formatTaxAmount(txn.amount, txn.currency);

    if (txn.type === "income" && !txn.counterparty) {
      push({
        kind: "income_counterparty",
        entityType: "transaction",
        entityId: txn.id,
        ruleKey: `income-counterparty:${txn.id}`,
        question: `¿De dónde vino este ingreso de ${label} el ${txn.date}?`,
      });
    }
    if (!txn.description) {
      push({
        kind: "missing_description",
        entityType: "transaction",
        entityId: txn.id,
        ruleKey: `description:${txn.id}`,
        question: `¿Qué fue este movimiento de ${label} el ${txn.date}? Agrega una descripción.`,
      });
    }
    if ((txn.type === "income" || txn.type === "yield") && txn.taxCategory === null) {
      const noun = txn.type === "yield" ? "rendimiento" : "ingreso";
      push({
        kind: "missing_tax_category",
        entityType: "transaction",
        entityId: txn.id,
        ruleKey: `tax-category:${txn.id}`,
        question: `¿Qué categoría fiscal tiene este ${noun} de ${label} el ${txn.date}?`,
      });
    }
    if (txn.type === "transfer" && (!txn.fromAccountId || !txn.toAccountId)) {
      push({
        kind: "transfer_one_side",
        entityType: "transaction",
        entityId: txn.id,
        ruleKey: `transfer-sides:${txn.id}`,
        question: `Esta transferencia de ${label} el ${txn.date} solo tiene un lado registrado. ¿Cuál es la otra cuenta?`,
      });
    }
  }

  for (const position of input.wealth) {
    if (position.currency === "COP") continue;
    if (position.rateToCop !== null && position.rateDate === yearEnd) continue;
    push({
      kind: "fx_rate_31dic",
      entityType: "account",
      entityId: position.accountId,
      ruleKey: `fx-31dic:${position.accountId}:${year}`,
      question: `La cuenta ${position.name} está en ${position.currency} y no hay una TRM confirmada del 31 de diciembre de ${year}. ¿Cuál fue la TRM de cierre?`,
    });
  }

  // Rendimientos de CDT o cajita sin retención registrada en el año.
  const withYield = new Set<string>();
  const withWithholding = new Set<string>();
  for (const txn of input.transactions) {
    const ids = [txn.fromAccountId, txn.toAccountId].filter((id): id is string => id !== null);
    if (txn.type === "yield") ids.forEach((id) => withYield.add(id));
    if (txn.taxCategory === "retencion_fuente") ids.forEach((id) => withWithholding.add(id));
  }
  for (const account of input.accounts) {
    if (account.kind !== "cdt" && account.kind !== "cajita") continue;
    if (!withYield.has(account.id) || withWithholding.has(account.id)) continue;
    push({
      kind: "cdt_withholding",
      entityType: "account",
      entityId: account.id,
      ruleKey: `cdt-withholding:${account.id}:${year}`,
      question: `${account.name} tuvo rendimientos en ${year} y no hay una retención registrada. ¿Tienes el certificado de retención?`,
    });
  }

  if (input.unexplainedCop !== null && cmp(dec(input.unexplainedCop), mul(dec(input.uvtCop), dec(String(PATRIMONIAL_TOLERANCE_UVT)))) > 0) {
    push({
      kind: "patrimonial_gap",
      entityType: "tax_year",
      entityId: String(year),
      ruleKey: `patrimonio-gap:${year}`,
      question: `El patrimonio líquido subió ${formatCop(input.unexplainedCop)} más que las rentas registradas en Lino en ${year}. ¿De dónde salió ese dinero?`,
    });
  }

  return candidates;
}

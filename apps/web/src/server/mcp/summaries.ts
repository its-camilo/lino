// Resúmenes en español de cada escritura. Se muestran al usuario antes de confirmar.
// Son puros: no leen la base, así que solo describen lo que pidió el cliente.

const TRANSACTION_TYPE_LABELS: Record<string, string> = {
  income: "ingreso",
  expense: "gasto",
  transfer: "transferencia",
  yield: "rendimiento",
  fee: "comisión",
  valuation_adjustment: "ajuste de valoración",
};

const ACCOUNT_KIND_LABELS: Record<string, string> = {
  cash: "efectivo",
  bank: "banco",
  virtual: "virtual",
  cajita: "cajita",
  cdt: "CDT",
  broker: "broker",
  portfolio: "portafolio",
  crypto: "cripto",
  credit_card: "tarjeta de crédito",
  loan: "crédito",
};

// Ocho caracteres bastan para reconocer un id en la lista de propuestas.
export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function transactionTypeLabel(type: string): string {
  return TRANSACTION_TYPE_LABELS[type] ?? type;
}

export function accountKindLabel(kind: string): string {
  return ACCOUNT_KIND_LABELS[kind] ?? kind;
}

// Monto tal como lo escribió el cliente, con su moneda.
export function formatAmount(amount: string, currency: string): string {
  return `${amount} ${currency}`;
}

export function summarizeAccountUpsert(input: {
  id?: string;
  name?: string;
  kind?: string;
  currency?: string;
  annualRateEa?: string | null;
}): string {
  const rate = input.annualRateEa === undefined ? null : input.annualRateEa === null ? "sin tasa" : `tasa ${(Number(input.annualRateEa) * 100).toFixed(2)} % E.A.`;
  if (input.id !== undefined) {
    const changes = [input.name && `nombre «${input.name}»`, input.currency && `moneda ${input.currency}`, rate].filter(Boolean);
    return `Editar cuenta ${shortId(input.id)}${changes.length ? `: ${changes.join(", ")}` : ""}`;
  }
  const kind = input.kind ? accountKindLabel(input.kind) : "cuenta";
  const base = `Crear cuenta «${input.name ?? "sin nombre"}» (${kind}, ${input.currency ?? "sin moneda"})`;
  return rate ? `${base}, ${rate}` : base;
}

export function summarizeCdtUpsert(input: {
  id?: string;
  name: string;
  currency: string;
  cdt: { principal: string; annualRateEa: string; termDays: number };
}): string {
  const rate = `${(Number(input.cdt.annualRateEa) * 100).toFixed(2)} % E.A.`;
  const head = input.id !== undefined ? `Editar CDT ${shortId(input.id)}` : "Crear CDT";
  return `${head} «${input.name}»: capital ${formatAmount(input.cdt.principal, input.currency)}, ${rate}, ${input.cdt.termDays} días`;
}

export function summarizeManualBalance(input: { accountId: string; ownBalance: string }): string {
  return `Fijar saldo propio de la cuenta ${shortId(input.accountId)} en ${input.ownBalance}`;
}

export function summarizeCardDebt(input: { accountId: string; currentDebt: string; creditLimit?: string }): string {
  const limit = input.creditLimit !== undefined ? `, cupo ${input.creditLimit}` : "";
  return `Fijar deuda de la cuenta ${shortId(input.accountId)} en ${input.currentDebt}${limit}`;
}

export function summarizeTransaction(input: {
  type: string;
  amount: string;
  currency: string;
  description?: string | null;
  category?: string | null;
}): string {
  const label = transactionTypeLabel(input.type);
  const detail = [input.description, input.category].filter(Boolean).join(" · ");
  return `Registrar ${label} de ${formatAmount(input.amount, input.currency)}${detail ? ` (${detail})` : ""}`;
}

export function summarizeTransactionUpdate(input: {
  id: string;
  amount?: string;
  currency?: string;
  description?: string | null;
  type?: string;
}): string {
  const changes: string[] = [];
  if (input.type) changes.push(`tipo ${transactionTypeLabel(input.type)}`);
  if (input.amount) changes.push(`monto ${formatAmount(input.amount, input.currency ?? "")}`.trim());
  if (input.description !== undefined) changes.push("descripción");
  return `Editar movimiento ${shortId(input.id)}${changes.length ? `: ${changes.join(", ")}` : ""}`;
}

export function summarizeReorder(input: { parentId: string | null; accountIds: string[] }): string {
  const level = input.parentId === null ? "en las raíces" : `bajo la cuenta ${shortId(input.parentId)}`;
  return `Reordenar ${input.accountIds.length} cuentas ${level}`;
}

export function summarizeCreditScoreUpsert(input: {
  id?: string;
  score?: number;
  recordedOn?: string;
  source?: string;
}): string {
  const parts = [
    input.score !== undefined ? `puntaje ${input.score}` : null,
    input.recordedOn !== undefined ? `fecha ${input.recordedOn}` : null,
    input.source !== undefined ? `fuente ${input.source}` : null,
  ].filter(Boolean);
  if (input.id !== undefined) {
    return `Editar puntaje crediticio ${shortId(input.id)}${parts.length ? `: ${parts.join(", ")}` : ""}`;
  }
  return `Registrar puntaje crediticio ${input.score ?? "?"} del ${input.recordedOn ?? "día sin fecha"}${input.source ? ` (${input.source})` : " (Bancolombia)"}`;
}

export function summarizeCreditScoreDelete(input: { id: string }): string {
  return `Borrar puntaje crediticio ${shortId(input.id)}`;
}

export function summarizeRevert(input: { auditId: string }): string {
  return `Revertir la entrada de bitácora ${shortId(input.auditId)}`;
}

import type { AccountKind, TransactionType } from "@lino/contracts";

export const KIND_LABELS: Record<AccountKind, string> = {
  cash: "Efectivo",
  bank: "Cuenta bancaria",
  virtual: "Cuenta virtual",
  cajita: "Cajita",
  cdt: "CDT",
  broker: "Bróker",
  portfolio: "Portafolio",
  crypto: "Cripto",
  credit_card: "Tarjeta de crédito",
  loan: "Préstamo",
};

export const TYPE_LABELS: Record<TransactionType, string> = {
  income: "Ingreso",
  expense: "Gasto",
  transfer: "Transferencia",
  yield: "Rendimiento",
  fee: "Comisión",
  valuation_adjustment: "Ajuste de valoración",
};

export const CDT_STATUS_LABELS: Record<"active" | "matured" | "cancelled", string> = {
  active: "Activo",
  matured: "Vencido",
  cancelled: "Cancelado",
};

// Nombres de herramientas en la bitácora (internos, con punto) y en el MCP (snake_case).
const TOOL_LABELS: Record<string, string> = {
  "accounts.create": "Crear cuenta",
  "accounts.update": "Editar cuenta",
  "accounts.archive": "Archivar cuenta",
  "accounts.upsert": "Crear o editar cuenta",
  "cdts.upsert": "Crear o editar CDT",
  "accounts.update_balance": "Actualizar saldo",
  "accounts.update_card_debt": "Actualizar deuda de tarjeta",
  "transactions.create": "Registrar movimiento",
  "transactions.update": "Editar movimiento",
  "settings.update": "Cambiar ajustes",
  "audit.revert": "Reversión",
  upsert_account: "Crear o editar cuenta",
  upsert_cdt: "Crear o editar CDT",
  update_manual_balance: "Actualizar saldo",
  update_card_debt: "Actualizar deuda de tarjeta",
  create_transaction: "Registrar movimiento",
  update_transaction: "Editar movimiento",
};

export function toolLabel(name: string | null): string {
  if (!name) return "Operación";
  return TOOL_LABELS[name] ?? name;
}

// Herramientas que la bitácora sabe revertir. Espejo de applyRevert en apps/web/src/server/audit-revert.ts.
export const REVERTIBLE_TOOLS: ReadonlySet<string> = new Set([
  "accounts.create",
  "accounts.update",
  "accounts.archive",
  "accounts.upsert",
  "cdts.upsert",
  "accounts.update_balance",
  "accounts.update_card_debt",
  "transactions.create",
  "transactions.update",
  "settings.update",
]);

export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  account: "Cuenta",
  transaction: "Movimiento",
  user_settings: "Ajustes",
  audit_log: "Reversión",
};

export const ACTOR_TYPE_LABELS: Record<string, string> = {
  ui: "Web",
  gemini_assistant: "Asistente",
  mcp_client: "Cliente MCP",
};

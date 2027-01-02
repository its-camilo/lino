import type {
  AccountKind,
  AssistantToolStatus,
  ExogenaConcept,
  TaxCategory,
  TaxCriterion,
  TaxPendingKind,
  TransactionType,
} from "@lino/contracts";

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
  "accounts.reorder": "Reordenar cuentas",
  "accounts.upsert": "Crear o editar cuenta",
  "cdts.upsert": "Crear o editar CDT",
  "accounts.update_balance": "Actualizar saldo",
  "accounts.update_card_debt": "Actualizar deuda de tarjeta",
  "transactions.create": "Registrar movimiento",
  "transactions.update": "Editar movimiento",
  "settings.update": "Cambiar ajustes",
  "audit.revert": "Reversión",
  "renta.pending.answer": "Respuesta a pendiente de Renta",
  "renta.sync_pendings": "Pendientes de Renta actualizados",
  "accrual.daily": "Rendimiento diario",
  "credit_scores.upsert": "Registrar o editar puntaje crediticio",
  "credit_scores.delete": "Borrar puntaje crediticio",
  upsert_account: "Crear o editar cuenta",
  upsert_cdt: "Crear o editar CDT",
  reorder_accounts: "Reordenar cuentas",
  update_manual_balance: "Actualizar saldo",
  update_card_debt: "Actualizar deuda de tarjeta",
  create_transaction: "Registrar movimiento",
  update_transaction: "Editar movimiento",
  answer_tax_pending: "Responder pendiente de Renta",
  classify_transaction: "Clasificar movimiento para Renta",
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
  "accounts.reorder",
  "accounts.upsert",
  "cdts.upsert",
  "accounts.update_balance",
  "accounts.update_card_debt",
  "transactions.create",
  "transactions.update",
  "settings.update",
  "accrual.daily",
]);

export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  account: "Cuenta",
  transaction: "Movimiento",
  user_settings: "Ajustes",
  audit_log: "Reversión",
  pending_item: "Pendiente de Renta",
  credit_score: "Puntaje crediticio",
};

export const ACTOR_TYPE_LABELS: Record<string, string> = {
  ui: "Web",
  gemini_assistant: "Asistente",
  mcp_client: "Cliente MCP",
  system: "Sistema",
};

// Herramientas que el asistente puede usar, en español. Las que no estén aquí se muestran con un texto genérico.
const ASSISTANT_TOOL_LABELS: Record<string, string> = {
  get_variation_attribution: "Análisis de variación",
  get_performance_metrics: "Métricas de rendimiento",
  list_accounts: "Cuentas",
  list_transactions: "Movimientos",
  upsert_account: "Crear o editar cuenta",
  reorder_accounts: "Reordenar cuentas",
  upsert_cdt: "Crear o editar CDT",
  update_manual_balance: "Actualizar saldo",
  update_card_debt: "Actualizar deuda de tarjeta",
  create_transaction: "Registrar movimiento",
  update_transaction: "Editar movimiento",
  get_net_worth: "Patrimonio neto",
  get_snapshots: "Historial de saldos",
  get_fx_rates: "Tasas de cambio",
  list_holdings: "Activos",
  get_integration_status: "Estado de integraciones",
  sync_integration: "Sincronizar integración",
  list_audit_logs: "Bitácora",
  list_pending_writes: "Pendientes",
  revert_audit_entry: "Revertir cambio",
  get_tax_draft: "Borrador de Renta",
  list_tax_pendings: "Pendientes de Renta",
  answer_tax_pending: "Responder pendiente de Renta",
  classify_transaction: "Clasificar movimiento",
  list_credit_scores: "Puntaje crediticio",
  upsert_credit_score: "Registrar o editar puntaje",
  delete_credit_score: "Borrar puntaje",
};

export function assistantToolLabel(name: string): string {
  return ASSISTANT_TOOL_LABELS[name] ?? "Consulta de Lino";
}

export const ASSISTANT_STATUS_LABELS: Record<AssistantToolStatus, string> = {
  ok: "Listo",
  applied: "Aplicado",
  pending_confirmation: "Pendiente de tu aprobación",
  rejected: "Rechazado",
  error: "No se pudo",
};

// ---------- Renta (M6) ----------

export const TAX_CATEGORY_LABELS: Record<TaxCategory, string> = {
  trabajo: "Trabajo",
  capital: "Capital",
  no_laboral: "No laboral",
  ganancia_ocasional: "Ganancia ocasional",
  deduccion_exenta: "Deducción o renta exenta",
  retencion_fuente: "Retención en la fuente",
  ingreso_no_constitutivo: "Ingreso no constitutivo",
  no_gravado: "No gravado",
};

export const EXOGENA_CONCEPT_LABELS: Record<ExogenaConcept, string> = {
  ingreso: "Ingreso",
  rendimiento: "Rendimiento",
  retencion: "Retención",
  consignacion: "Consignación",
  consumo_tarjeta: "Consumo con tarjeta",
  pago_tarjeta: "Pago de tarjeta",
  compra: "Compra o gasto",
};

export const TAX_PENDING_KIND_LABELS: Record<TaxPendingKind, string> = {
  income_counterparty: "Ingreso sin contraparte",
  missing_description: "Movimiento sin descripción",
  missing_tax_category: "Sin categoría fiscal",
  transfer_one_side: "Transferencia con un solo lado",
  fx_rate_31dic: "TRM del 31 de diciembre",
  cdt_withholding: "Retención de CDT o cajita",
  patrimonial_gap: "Diferencia patrimonial",
};

export const TAX_CRITERION_LABELS: Record<TaxCriterion["key"], string> = {
  patrimonio: "Patrimonio bruto",
  ingresos: "Ingresos brutos",
  consumos_tarjeta: "Consumos con tarjeta",
  compras: "Compras y consumos totales",
  consignaciones: "Consignaciones e inversiones",
};

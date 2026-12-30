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

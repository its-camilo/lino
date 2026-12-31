import type { CurrencyCode, IntegrationProvider } from "@lino/contracts";
import { ApiError } from "../errors";

// Resultado normalizado de leer un proveedor. Lo consume la sincronización, no la UI.
// Todos los montos son texto decimal en la moneda que indica cada campo.

export interface SyncHoldingInput {
  assetSymbol: string;
  quantity: string;
  // Moneda en la que el proveedor expresa el precio y el valor.
  currency: CurrencyCode;
  priceLocal: string | null;
  valueLocal: string | null;
}

// Cuenta raíz de la integración. Binance la usa como su única cuenta y lleva todos los holdings.
// IBKR la usa solo como agrupador de sus portafolios, sin saldo propio.
export interface SyncRootInput {
  externalRef: IntegrationProvider;
  name: string;
  kind: "crypto" | "broker";
  institution: string;
  currency: CurrencyCode;
  // Saldo propio de la raíz en su moneda: suma de sus holdings.
  ownBalance: string;
  holdings: SyncHoldingInput[];
}

// Portafolio de IBKR: una cuenta hija de la raíz, con su propio saldo y holdings.
export interface SyncAccountInput {
  externalRef: string;
  name: string;
  // accountAlias y model de AccountInformation en Flex. Null si el reporte no los trae.
  alias: string | null;
  model: string | null;
  kind: "portfolio";
  institution: string;
  currency: CurrencyCode;
  ownBalance: string;
  holdings: SyncHoldingInput[];
}

export interface ProviderSnapshot {
  provider: IntegrationProvider;
  root: SyncRootInput;
  accounts: SyncAccountInput[];
  // Cuentas que existen pero no se pudieron leer. Nunca se archivan en esta sincronización.
  unreadRefs: string[];
  warnings: string[];
}

// Error esperado de una integración. El mensaje va en español y puede llegar a la UI.
export class ProviderError extends ApiError {
  constructor(message: string, status = 422) {
    super(status, message);
    this.name = "ProviderError";
  }
}

// Dependencias externas inyectables. En producción son fetch real y temporizadores reales.
export interface ProviderDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

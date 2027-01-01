// Formas de respuesta de la API. Las usan el servidor y los componentes cliente.
import type {
  Account,
  CurrencyCode,
  IntegrationProvider,
  McpTokenDto,
  PendingWriteDto,
  SyncResultDto,
  Transaction,
  UserSettings,
} from "@lino/contracts";
import type { AccountTreeSummary, ForecastResult, VariationResult } from "@lino/core";

export interface AccountTreeNodeDto extends Account {
  ownBalanceNative: string;
  subtreeBalanceNative: string;
  children: AccountTreeNodeDto[];
}

export interface AccountsResponse {
  nativeCurrency: string;
  summary: AccountTreeSummary;
  roots: AccountTreeNodeDto[];
  accounts: Account[];
}

export interface OverviewPoint {
  date: string;
  grossBalance: string;
  netWorth: string;
  buyingPower: string;
}

export interface OverviewResponse {
  period: { key: string; start: string; end: string };
  nativeCurrency: string;
  current: AccountTreeSummary;
  series: OverviewPoint[];
  variation: VariationResult | null;
  forecast: ForecastResult | null;
  trm: { date: string; rate: string; source: string } | null;
}

export type TransactionsResponse = Transaction[];
export type SettingsResponse = UserSettings;

// Respuesta de crear un token MCP. `token` es el valor en claro y solo llega en esta respuesta.
export interface CreatedMcpTokenDto {
  token: string;
  mcpToken: McpTokenDto;
}

// Propuesta aprobada: la escritura ya corrió y dejó su entrada en la bitácora.
export interface ApprovePendingWriteResponse {
  proposal: PendingWriteDto;
  result: unknown;
  replayed: boolean;
  auditLogId: string;
}

export interface RevertAuditResponse {
  result: { revertedAuditId: string; revertedToolName: string | null };
  replayed: boolean;
  auditLogId: string;
}

// Resultado de "Probar conexión": saldos leídos del proveedor. No se guarda nada en Lino.
export interface IntegrationPreviewDto {
  provider: IntegrationProvider;
  warnings: string[];
  accounts: Array<{
    name: string;
    currency: CurrencyCode;
    ownBalance: string;
    holdings: Array<{ assetSymbol: string; quantity: string; currency: CurrencyCode; valueLocal: string | null }>;
  }>;
}

// Respuesta de sincronizar. `preview` son los saldos que esta sincronización acaba de leer y guardar.
// Es null en un reintento idempotente: la UI debe borrar el resultado anterior en ese caso.
export interface IntegrationSyncResultDto extends SyncResultDto {
  preview: IntegrationPreviewDto | null;
}

export interface IntegrationDeleteResultDto {
  provider: IntegrationProvider;
  archivedAccounts: number;
}

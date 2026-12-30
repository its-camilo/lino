// Formas de respuesta de la API. Las usan el servidor y los componentes cliente.
import type { Account, Transaction, UserSettings } from "@lino/contracts";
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

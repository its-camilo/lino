import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// Esquema Drizzle. Las migraciones reales viven en drizzle/*.sql (fuente de verdad del DDL).
// Mantén este archivo y el SQL sincronizados.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
};

// Montos, saldos y tasas: numeric, leídos como texto decimal para no perder precisión.
const money = (name: string) => numeric(name, { precision: 20, scale: 4 });

// ---------- Better Auth (solo Google) ----------

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  ...timestamps,
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

// Nombre SQL distinto de `accounts` (financiera) para evitar colisiones.
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("auth_accounts_provider_account_uq").on(t.providerId, t.accountId),
    index("auth_accounts_user_id_idx").on(t.userId),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

// ---------- Ajustes de usuario ----------

export const userSettings = pgTable(
  "user_settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    displayName: text("display_name"),
    avatarUrl: text("avatar_url"),
    nativeCurrency: text("native_currency").default("COP").notNull(),
    theme: text("theme").default("claro").notNull(),
    hideBalances: boolean("hide_balances").default(false).notNull(),
    aiConfirmWrites: boolean("ai_confirm_writes").default(true).notNull(),
    // Tasa E.A. manual para Sharpe y Sortino. Null: se usa la automática (0012_risk_free_rate.sql).
    riskFreeRateEa: numeric("risk_free_rate_ea", { precision: 10, scale: 6 }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("user_settings_theme_check", sql`${t.theme} IN ('claro', 'oscuro', 'buckme')`),
    check(
      "user_settings_risk_free_rate_check",
      sql`${t.riskFreeRateEa} IS NULL OR (${t.riskFreeRateEa} >= 0 AND ${t.riskFreeRateEa} <= 1)`,
    ),
  ],
);

// ---------- Cuentas (árbol) ----------

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => accounts.id),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    institution: text("institution"),
    currency: text("currency").default("COP").notNull(),
    ownBalance: money("own_balance").default("0").notNull(),
    syncSource: text("sync_source").default("manual").notNull(),
    externalRef: text("external_ref"),
    // true si el usuario renombró una cuenta sincronizada. La sincronización no vuelve a pisar el nombre.
    nameCustom: boolean("name_custom").default(false).notNull(),
    creditLimit: money("credit_limit"),
    currentDebt: money("current_debt"),
    cardType: text("card_type"),
    billingDay: integer("billing_day"),
    dueDay: integer("due_day"),
    isLiability: boolean("is_liability").default(false).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // Tasa E.A. del saldo propio de una cajita. Null: sin rendimiento.
    annualRateEa: numeric("annual_rate_ea", { precision: 10, scale: 6 }),
    // Último día civil de Bogotá acumulado en el saldo propio.
    lastAccruedOn: date("last_accrued_on", { mode: "string" }),
    // Posición entre las hermanas del mismo padre (raíces incluidas). Lo asigna el trigger accounts_sort_order al entrar a un nivel.
    sortOrder: integer("sort_order").default(0).notNull(),
    ...timestamps,
  },
  (t) => [
    index("accounts_user_parent_idx").on(t.userId, t.parentId),
    index("accounts_user_parent_order_idx").on(t.userId, t.parentId, t.sortOrder, t.createdAt),
    index("accounts_sync_ref_idx").on(t.userId, t.syncSource, t.externalRef),
    check(
      "accounts_annual_rate_check",
      sql`${t.annualRateEa} IS NULL OR (${t.annualRateEa} >= 0 AND ${t.annualRateEa} <= 1 AND ${t.kind} = 'cajita')`,
    ),
    check(
      "accounts_kind_check",
      sql`${t.kind} IN ('cash', 'bank', 'virtual', 'cajita', 'cdt', 'broker', 'portfolio', 'crypto', 'credit_card', 'loan')`,
    ),
    check("accounts_billing_day_check", sql`${t.billingDay} IS NULL OR ${t.billingDay} BETWEEN 1 AND 31`),
    check("accounts_due_day_check", sql`${t.dueDay} IS NULL OR ${t.dueDay} BETWEEN 1 AND 31`),
  ],
);

// Detalle de nodos tipo CDT. La cuenta padre es la cuenta o cajita donde vive el CDT.
export const cdts = pgTable(
  "cdts",
  {
    accountId: uuid("account_id")
      .primaryKey()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    principal: money("principal").notNull(),
    annualRateEa: numeric("annual_rate_ea", { precision: 10, scale: 6 }).notNull(),
    termDays: integer("term_days").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    maturityDate: date("maturity_date", { mode: "string" }).notNull(),
    withholdingTaxRate: numeric("withholding_tax_rate", { precision: 10, scale: 6 }).default("0.04").notNull(),
    status: text("status").default("active").notNull(),
  },
  (t) => [
    check("cdts_status_check", sql`${t.status} IN ('active', 'matured', 'cancelled')`),
    check("cdts_dates_check", sql`${t.maturityDate} > ${t.startDate}`),
  ],
);

// ---------- Tipos de cambio (globales, sin RLS) ----------

export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date", { mode: "string" }).notNull(),
    baseCurrency: text("base_currency").notNull(),
    quoteCurrency: text("quote_currency").notNull(),
    rate: numeric("rate", { precision: 20, scale: 6 }).notNull(),
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("fx_rates_date_pair_uq").on(t.date, t.baseCurrency, t.quoteCurrency)],
);

// ---------- Movimientos ----------

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    amount: money("amount").notNull(),
    currency: text("currency").notNull(),
    fxRateToNative: numeric("fx_rate_to_native", { precision: 20, scale: 6 }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    description: text("description"),
    category: text("category"),
    fromAccountId: uuid("from_account_id").references(() => accounts.id),
    toAccountId: uuid("to_account_id").references(() => accounts.id),
    counterparty: text("counterparty"),
    supportUrl: text("support_url"),
    taxCategory: text("tax_category"),
    transferGroupId: uuid("transfer_group_id"),
    source: text("source").default("manual").notNull(),
    externalId: text("external_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Evita importar dos veces el mismo movimiento de una integración.
    uniqueIndex("transactions_source_external_uq")
      .on(t.userId, t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    check(
      "transactions_type_check",
      sql`${t.type} IN ('income', 'expense', 'transfer', 'yield', 'fee', 'valuation_adjustment')`,
    ),
  ],
);

// ---------- Snapshots ----------

export const dailySnapshots = pgTable(
  "daily_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    nativeCurrency: text("native_currency").notNull(),
    grossBalance: money("gross_balance").notNull(),
    totalDebt: money("total_debt").notNull(),
    netWorth: money("net_worth").notNull(),
    availableCredit: money("available_credit").notNull(),
    buyingPower: money("buying_power").notNull(),
    netExternalFlow: money("net_external_flow").default("0").notNull(),
    // True si ese día se tomó la foto de holdings (aunque estuviera vacía). Los días anteriores a la foto no la tienen.
    holdingsSnapshotted: boolean("holdings_snapshotted").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("daily_snapshots_user_date_uq").on(t.userId, t.date)],
);

export const dailyAccountSnapshots = pgTable(
  "daily_account_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    ownBalanceLocal: money("own_balance_local").notNull(),
    subtreeBalanceNative: money("subtree_balance_native").notNull(),
    currency: text("currency").notNull(),
    fxRate: numeric("fx_rate", { precision: 20, scale: 6 }).notNull(),
    externalFlowLocal: money("external_flow_local").default("0").notNull(),
    internalFlowLocal: money("internal_flow_local").default("0").notNull(),
  },
  (t) => [uniqueIndex("daily_account_snapshots_user_account_date_uq").on(t.userId, t.accountId, t.date)],
);

// Foto diaria de holdings por cuenta (M4). Valor en la moneda de la cuenta; null si no hubo tasa.
export const dailyHoldingSnapshots = pgTable(
  "daily_holding_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    assetSymbol: text("asset_symbol").notNull(),
    quantity: numeric("quantity", { precision: 30, scale: 10 }).notNull(),
    valueLocal: money("value_local"),
    currency: text("currency").notNull(),
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("daily_holding_snapshots_user_account_date_asset_uq").on(t.userId, t.accountId, t.date, t.assetSymbol),
    index("daily_holding_snapshots_user_date_idx").on(t.userId, t.date),
  ],
);

// ---------- Auditoría ----------

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorType: text("actor_type").notNull(),
    actorLabel: text("actor_label"),
    toolName: text("tool_name"),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    beforeJson: jsonb("before_json"),
    afterJson: jsonb("after_json"),
    idempotencyKey: text("idempotency_key"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Una escritura idempotente solo se registra una vez por usuario.
    uniqueIndex("audit_logs_user_idempotency_uq")
      .on(t.userId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    // Listado de la Bitácora, del más reciente al más antiguo.
    index("audit_logs_user_created_idx").on(t.userId, t.createdAt.desc()),
    check("audit_logs_actor_type_check", sql`${t.actorType} IN ('ui', 'gemini_assistant', 'mcp_client', 'system')`),
  ],
);

// ---------- MCP de Lino (M2) ----------

// Solo se guarda el hash SHA-256 del token. El prefijo sirve para reconocerlo en la UI.
export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("mcp_tokens_user_created_idx").on(t.userId, t.createdAt.desc()),
    check(
      "mcp_tokens_scopes_check",
      sql`cardinality(${t.scopes}) >= 1 AND ${t.scopes} <@ ARRAY['lino:read', 'lino:write']::text[]`,
    ),
  ],
);

// Escrituras que esperan confirmación. Al aprobarse se registran en audit_logs.
export const mcpPendingWrites = pgTable(
  "mcp_pending_writes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenId: uuid("token_id").references(() => mcpTokens.id, { onDelete: "set null" }),
    actorType: text("actor_type").notNull(),
    actorLabel: text("actor_label").notNull(),
    toolName: text("tool_name").notNull(),
    inputJson: jsonb("input_json").notNull(),
    summary: text("summary").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").default("pending").notNull(),
    auditLogId: uuid("audit_log_id").references(() => auditLogs.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("mcp_pending_writes_user_idempotency_uq").on(t.userId, t.idempotencyKey),
    index("mcp_pending_writes_user_status_idx").on(t.userId, t.status, t.createdAt.desc()),
    check(
      "mcp_pending_writes_actor_type_check",
      sql`${t.actorType} IN ('mcp_client', 'gemini_assistant')`,
    ),
    check("mcp_pending_writes_status_check", sql`${t.status} IN ('pending', 'approved', 'rejected')`),
  ],
);

// ---------- OAuth 2.1 del MCP (M3) ----------
// Clientes registrados por DCR. Global, sin user_id. El secreto solo se guarda como hash.
export const oauthClients = pgTable(
  "oauth_clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: text("client_id").notNull().unique(),
    clientSecretHash: text("client_secret_hash"),
    clientName: text("client_name").notNull(),
    redirectUris: text("redirect_uris").array().notNull(),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method").default("none").notNull(),
    grantTypes: text("grant_types").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      "oauth_clients_auth_method_check",
      sql`${t.tokenEndpointAuthMethod} IN ('none', 'client_secret_post', 'client_secret_basic')`,
    ),
    check(
      "oauth_clients_secret_check",
      sql`(${t.tokenEndpointAuthMethod} = 'none') = (${t.clientSecretHash} IS NULL)`,
    ),
    check("oauth_clients_redirect_uris_check", sql`cardinality(${t.redirectUris}) >= 1`),
  ],
);

// Un grant es un cliente autorizado por un usuario. Un par usuario-cliente tiene un solo grant.
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("oauth_grants_user_client_uq").on(t.userId, t.clientId),
    index("oauth_grants_user_created_idx").on(t.userId, t.createdAt.desc()),
    check(
      "oauth_grants_scopes_check",
      sql`cardinality(${t.scopes}) >= 1 AND ${t.scopes} <@ ARRAY['lino:read', 'lino:write']::text[]`,
    ),
  ],
);

// Códigos de un solo uso. Solo se guarda el hash.
export const oauthAuthorizationCodes = pgTable("oauth_authorization_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  codeHash: text("code_hash").notNull().unique(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.clientId, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  scopes: text("scopes").array().notNull(),
  codeChallenge: text("code_challenge").notNull(),
  resource: text("resource"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Access y refresh opacos. Solo se guardan hashes SHA-256.
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessTokenHash: text("access_token_hash").notNull().unique(),
    refreshTokenHash: text("refresh_token_hash").unique(),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    authorizationCodeHash: text("authorization_code_hash"),
  },
  (t) => [
    index("oauth_tokens_grant_idx").on(t.grantId),
    index("oauth_tokens_code_hash_idx")
      .on(t.authorizationCodeHash)
      .where(sql`${t.authorizationCodeHash} IS NOT NULL`),
  ],
);

// ---------- Integraciones de solo lectura (M3) ----------

// Credenciales de Binance o IBKR cifradas con AES-256-GCM. La API nunca devuelve el payload.
export const integrationCredentials = pgTable(
  "integration_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    iv: text("iv").notNull(),
    authTag: text("auth_tag").notNull(),
    keyHint: text("key_hint").notNull(),
    expiresAt: date("expires_at", { mode: "string" }),
    status: text("status").default("ok").notNull(),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastError: text("last_error"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("integration_credentials_user_provider_uq").on(t.userId, t.provider),
    check("integration_credentials_provider_check", sql`${t.provider} IN ('binance', 'ibkr')`),
    check("integration_credentials_status_check", sql`${t.status} IN ('ok', 'error')`),
  ],
);

// Holdings por cuenta. Valor propio del nodo por activo, en USD y en la moneda nativa.
export const accountHoldings = pgTable(
  "account_holdings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    assetSymbol: text("asset_symbol").notNull(),
    quantity: numeric("quantity", { precision: 30, scale: 10 }).notNull(),
    priceUsd: numeric("price_usd", { precision: 30, scale: 10 }),
    valueUsd: money("value_usd"),
    valueNative: money("value_native"),
    currency: text("currency"),
    source: text("source").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("account_holdings_account_asset_uq").on(t.accountId, t.assetSymbol),
    index("account_holdings_user_idx").on(t.userId),
  ],
);

// Precios de activos. Tabla global, sin RLS.
export const assetPrices = pgTable(
  "asset_prices",
  {
    assetSymbol: text("asset_symbol").notNull(),
    quoteCurrency: text("quote_currency").notNull(),
    price: numeric("price", { precision: 30, scale: 10 }).notNull(),
    source: text("source").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.assetSymbol, t.quoteCurrency] })],
);

// ---------- Asistente con Gemini (M5) ----------

// Conversaciones del asistente. El título por defecto lo cambia el primer mensaje.
export const assistantThreads = pgTable(
  "assistant_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("assistant_threads_user_updated_idx").on(t.userId, t.updatedAt.desc())],
);

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: text("content").notNull(),
    toolCallsJson: jsonb("tool_calls_json"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("assistant_messages_thread_created_idx").on(t.threadId, t.createdAt),
    check("assistant_messages_role_check", sql`${t.role} IN ('user', 'assistant')`),
  ],
);

// ---------- Renta (M6) ----------

// Parámetros por año gravable. Tabla global, sin RLS: lino_app solo lee (ver 0009_renta.sql).
export const taxYears = pgTable("tax_years", {
  year: integer("year").primaryKey(),
  uvtCop: numeric("uvt_cop", { precision: 20, scale: 4 }).notNull(),
  wealthThresholdUvt: integer("wealth_threshold_uvt").default(4500).notNull(),
  incomeThresholdUvt: integer("income_threshold_uvt").default(1400).notNull(),
  cardThresholdUvt: integer("card_threshold_uvt").default(1400).notNull(),
  purchasesThresholdUvt: integer("purchases_threshold_uvt").default(1400).notNull(),
  depositsThresholdUvt: integer("deposits_threshold_uvt").default(1400).notNull(),
  exemptDeductionsCapUvt: integer("exempt_deductions_cap_uvt").default(1340).notNull(),
  exemptDeductionsCapPct: numeric("exempt_deductions_cap_pct", { precision: 6, scale: 4 }).default("0.4000").notNull(),
  occasionalGainRate: numeric("occasional_gain_rate", { precision: 6, scale: 4 }).default("0.1500").notNull(),
  resolutionRef: text("resolution_ref").notNull(),
});

// Pendientes de cualquier módulo. Por usuario, con RLS.
export const pendingItems = pgTable(
  "pending_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    module: text("module").notNull(),
    taxYear: integer("tax_year"),
    kind: text("kind").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    ruleKey: text("rule_key").notNull(),
    question: text("question").notNull(),
    answer: text("answer"),
    status: text("status").default("open").notNull(),
    resolutionAuditId: uuid("resolution_audit_id").references(() => auditLogs.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    unique("pending_items_user_rule_uq").on(t.userId, t.ruleKey),
    index("pending_items_user_status_year_idx").on(t.userId, t.status, t.taxYear),
    check("pending_items_status_check", sql`${t.status} IN ('open', 'resolved', 'dismissed')`),
  ],
);

// ---------- Puntaje crediticio (orientativo) ----------

// Puntaje que la persona registra a mano (por defecto Bancolombia). Historial por fecha, con RLS.
export const creditScores = pgTable(
  "credit_scores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    recordedOn: date("recorded_on", { mode: "string" }).notNull(),
    source: text("source").default("Bancolombia").notNull(),
    ...timestamps,
  },
  (t) => [
    index("credit_scores_user_recorded_idx").on(t.userId, t.recordedOn, t.createdAt),
    check("credit_scores_score_check", sql`${t.score} >= 0`),
  ],
);

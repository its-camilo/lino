-- Lino: integraciones de solo lectura con Binance e IBKR (M3).
-- Las credenciales van cifradas con AES-256-GCM en la aplicación; la base solo guarda el texto cifrado.
-- Las tablas por usuario tienen RLS: user_id debe coincidir con app.current_user_id.

-- ---------- Credenciales cifradas por proveedor ----------

CREATE TABLE integration_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider text NOT NULL,
  encrypted_payload text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  -- Solo los últimos 4 caracteres de la API key o del token, para reconocerlos en la UI.
  key_hint text NOT NULL,
  -- Vencimiento del token Flex de IBKR. Lino avisa 30 días antes.
  expires_at date,
  status text DEFAULT 'ok' NOT NULL,
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT integration_credentials_provider_check CHECK (provider IN ('binance', 'ibkr')),
  CONSTRAINT integration_credentials_status_check CHECK (status IN ('ok', 'error')),
  CONSTRAINT integration_credentials_user_provider_uq UNIQUE (user_id, provider)
);

-- ---------- Holdings por cuenta (posiciones, saldos de cripto y efectivo) ----------

CREATE TABLE account_holdings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  asset_symbol text NOT NULL,
  quantity numeric(30, 10) NOT NULL,
  price_usd numeric(30, 10),
  value_usd numeric(20, 4),
  value_native numeric(20, 4),
  currency text,
  source text NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT account_holdings_account_asset_uq UNIQUE (account_id, asset_symbol)
);
CREATE INDEX account_holdings_user_idx ON account_holdings (user_id);

-- Búsqueda de cuentas sincronizadas por proveedor y referencia externa.
CREATE INDEX accounts_sync_ref_idx ON accounts (user_id, sync_source, external_ref);

-- ---------- Precios de activos (global, sin RLS) ----------

CREATE TABLE asset_prices (
  asset_symbol text NOT NULL,
  quote_currency text NOT NULL,
  price numeric(30, 10) NOT NULL,
  source text NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  PRIMARY KEY (asset_symbol, quote_currency)
);

-- ---------- Bitácora: la sincronización automática usa el actor 'system' ----------

ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_actor_type_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_actor_type_check
  CHECK (actor_type IN ('ui', 'gemini_assistant', 'mcp_client', 'system'));

-- ---------- Triggers de propiedad ----------

-- La cuenta de un holding debe ser del mismo usuario (las claves foráneas no pasan por RLS).
CREATE TRIGGER account_holdings_assert_account_owner
  BEFORE INSERT OR UPDATE OF account_id, user_id ON account_holdings
  FOR EACH ROW EXECUTE FUNCTION assert_referenced_accounts_owned('account_id');

-- ---------- Row Level Security ----------

ALTER TABLE integration_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY integration_credentials_isolation ON integration_credentials
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE account_holdings ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_holdings FORCE ROW LEVEL SECURITY;
CREATE POLICY account_holdings_isolation ON account_holdings
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

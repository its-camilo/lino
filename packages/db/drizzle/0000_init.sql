-- Lino: esquema inicial (M1).
-- Montos y tasas en numeric. Fechas en UTC salvo las marcadas como date.
-- Las tablas de usuario tienen RLS: user_id debe coincidir con app.current_user_id,
-- que se fija dentro de una transacción con withUserContext().

-- ---------- Better Auth (solo Google) ----------

CREATE TABLE users (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  email_verified boolean DEFAULT false NOT NULL,
  image text,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  token text NOT NULL UNIQUE,
  ip_address text,
  user_agent text,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE auth_accounts (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX auth_accounts_provider_account_uq ON auth_accounts (provider_id, account_id);
CREATE INDEX auth_accounts_user_id_idx ON auth_accounts (user_id);

CREATE TABLE verifications (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX verifications_identifier_idx ON verifications (identifier);

-- ---------- Ajustes de usuario ----------

CREATE TABLE user_settings (
  user_id text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  display_name text,
  avatar_url text,
  native_currency text DEFAULT 'COP' NOT NULL,
  theme text DEFAULT 'claro' NOT NULL,
  hide_balances boolean DEFAULT false NOT NULL,
  ai_confirm_writes boolean DEFAULT true NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT user_settings_theme_check CHECK (theme IN ('claro', 'oscuro', 'buckme'))
);

-- ---------- Cuentas (árbol de profundidad arbitraria) ----------

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_id uuid REFERENCES accounts (id),
  name text NOT NULL,
  kind text NOT NULL,
  institution text,
  currency text DEFAULT 'COP' NOT NULL,
  own_balance numeric(20, 4) DEFAULT '0' NOT NULL,
  sync_source text DEFAULT 'manual' NOT NULL,
  external_ref text,
  credit_limit numeric(20, 4),
  current_debt numeric(20, 4),
  card_type text,
  billing_day integer,
  due_day integer,
  is_liability boolean DEFAULT false NOT NULL,
  archived_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT accounts_kind_check CHECK (
    kind IN ('cash', 'bank', 'virtual', 'cajita', 'cdt', 'broker', 'portfolio', 'crypto', 'credit_card', 'loan')
  ),
  CONSTRAINT accounts_billing_day_check CHECK (billing_day IS NULL OR billing_day BETWEEN 1 AND 31),
  CONSTRAINT accounts_due_day_check CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31)
);
CREATE INDEX accounts_user_parent_idx ON accounts (user_id, parent_id);

-- Rechaza padre propio, padre de otro usuario y ciclos en el árbol.
CREATE OR REPLACE FUNCTION prevent_account_cycle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_owner text;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'Una cuenta no puede ser padre de sí misma'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Con RLS, el padre de otro usuario no es visible y se trata como inexistente.
  SELECT a.user_id INTO parent_owner FROM accounts a WHERE a.id = NEW.parent_id;
  IF parent_owner IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'El padre debe existir y pertenecer al mismo usuario'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Si el nuevo padre desciende de la cuenta actual, la asignación cierra un ciclo.
  IF EXISTS (
    WITH RECURSIVE ancestors (id, parent_id) AS (
      SELECT a.id, a.parent_id FROM accounts a WHERE a.id = NEW.parent_id
      UNION
      SELECT a.id, a.parent_id FROM accounts a JOIN ancestors anc ON a.id = anc.parent_id
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Ciclo en el árbol de cuentas'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER accounts_prevent_cycle
  BEFORE INSERT OR UPDATE OF parent_id, user_id ON accounts
  FOR EACH ROW EXECUTE FUNCTION prevent_account_cycle();

-- Las claves foráneas no pasan por RLS. Este trigger impide que una fila apunte
-- a una cuenta de otro usuario. Recibe los nombres de columna como argumentos.
CREATE OR REPLACE FUNCTION assert_referenced_accounts_owned() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  col text;
  ref_id uuid;
  ref_owner text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    ref_id := (to_jsonb(NEW) ->> col)::uuid;
    CONTINUE WHEN ref_id IS NULL;

    SELECT a.user_id INTO ref_owner FROM accounts a WHERE a.id = ref_id;
    IF ref_owner IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'La cuenta de % no existe o no pertenece al usuario', col
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

-- ---------- CDT (nodo tipo cdt) ----------

CREATE TABLE cdts (
  account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  principal numeric(20, 4) NOT NULL,
  annual_rate_ea numeric(10, 6) NOT NULL,
  term_days integer NOT NULL,
  start_date date NOT NULL,
  maturity_date date NOT NULL,
  withholding_tax_rate numeric(10, 6) DEFAULT 0.04 NOT NULL,
  status text DEFAULT 'active' NOT NULL,
  CONSTRAINT cdts_status_check CHECK (status IN ('active', 'matured', 'cancelled')),
  CONSTRAINT cdts_dates_check CHECK (maturity_date > start_date)
);

CREATE TRIGGER cdts_assert_account_owner
  BEFORE INSERT OR UPDATE OF account_id, user_id ON cdts
  FOR EACH ROW EXECUTE FUNCTION assert_referenced_accounts_owned('account_id');

-- ---------- Tipos de cambio (globales, sin RLS) ----------

CREATE TABLE fx_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date NOT NULL,
  base_currency text NOT NULL,
  quote_currency text NOT NULL,
  rate numeric(20, 6) NOT NULL,
  source text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX fx_rates_date_pair_uq ON fx_rates (date, base_currency, quote_currency);

-- ---------- Movimientos ----------

CREATE TABLE transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type text NOT NULL,
  amount numeric(20, 4) NOT NULL,
  currency text NOT NULL,
  fx_rate_to_native numeric(20, 6),
  occurred_at timestamptz NOT NULL,
  description text,
  category text,
  from_account_id uuid REFERENCES accounts (id),
  to_account_id uuid REFERENCES accounts (id),
  counterparty text,
  support_url text,
  tax_category text,
  transfer_group_id uuid,
  source text DEFAULT 'manual' NOT NULL,
  external_id text,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT transactions_type_check CHECK (
    type IN ('income', 'expense', 'transfer', 'yield', 'fee', 'valuation_adjustment')
  )
);
CREATE UNIQUE INDEX transactions_source_external_uq
  ON transactions (user_id, source, external_id) WHERE external_id IS NOT NULL;

CREATE TRIGGER transactions_assert_account_owner
  BEFORE INSERT OR UPDATE OF from_account_id, to_account_id, user_id ON transactions
  FOR EACH ROW EXECUTE FUNCTION assert_referenced_accounts_owned('from_account_id', 'to_account_id');

-- ---------- Snapshots ----------

CREATE TABLE daily_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  date date NOT NULL,
  native_currency text NOT NULL,
  gross_balance numeric(20, 4) NOT NULL,
  total_debt numeric(20, 4) NOT NULL,
  net_worth numeric(20, 4) NOT NULL,
  available_credit numeric(20, 4) NOT NULL,
  buying_power numeric(20, 4) NOT NULL,
  net_external_flow numeric(20, 4) DEFAULT '0' NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX daily_snapshots_user_date_uq ON daily_snapshots (user_id, date);

CREATE TABLE daily_account_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  date date NOT NULL,
  own_balance_local numeric(20, 4) NOT NULL,
  subtree_balance_native numeric(20, 4) NOT NULL,
  currency text NOT NULL,
  fx_rate numeric(20, 6) NOT NULL,
  external_flow_local numeric(20, 4) DEFAULT '0' NOT NULL,
  internal_flow_local numeric(20, 4) DEFAULT '0' NOT NULL
);
CREATE UNIQUE INDEX daily_account_snapshots_user_account_date_uq
  ON daily_account_snapshots (user_id, account_id, date);

CREATE TRIGGER daily_account_snapshots_assert_account_owner
  BEFORE INSERT OR UPDATE OF account_id, user_id ON daily_account_snapshots
  FOR EACH ROW EXECUTE FUNCTION assert_referenced_accounts_owned('account_id');

-- ---------- Auditoría ----------

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  actor_type text NOT NULL,
  actor_label text,
  tool_name text,
  entity_type text NOT NULL,
  entity_id text,
  before_json jsonb,
  after_json jsonb,
  idempotency_key text,
  confirmed_at timestamptz,
  reverted_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT audit_logs_actor_type_check CHECK (actor_type IN ('ui', 'gemini_assistant', 'mcp_client'))
);
CREATE UNIQUE INDEX audit_logs_user_idempotency_uq
  ON audit_logs (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- ---------- Row Level Security ----------
-- user_id se compara como texto: los IDs de Better Auth son text.
-- Si app.current_user_id no está fijado, current_setting devuelve NULL y no hay filas.

ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY user_settings_isolation ON user_settings
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY accounts_isolation ON accounts
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE cdts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cdts FORCE ROW LEVEL SECURITY;
CREATE POLICY cdts_isolation ON cdts
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY transactions_isolation ON transactions
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE daily_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY daily_snapshots_isolation ON daily_snapshots
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE daily_account_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_account_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY daily_account_snapshots_isolation ON daily_account_snapshots
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_isolation ON audit_logs
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

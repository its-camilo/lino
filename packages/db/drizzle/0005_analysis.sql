-- Lino: análisis de variación (M4). Foto diaria de los holdings de cada cuenta, para repartir la
-- variación del periodo entre activos. Aditiva: no cambia tablas existentes.
-- Las tablas por usuario tienen RLS: user_id debe coincidir con app.current_user_id.

-- ---------- Holdings por día ----------

CREATE TABLE daily_holding_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  date date NOT NULL,
  asset_symbol text NOT NULL,
  quantity numeric(30, 10) NOT NULL,
  -- Valor del activo en la moneda de la cuenta (currency). Null si no hubo tasa para convertirlo.
  value_local numeric(20, 4),
  currency text NOT NULL,
  source text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT daily_holding_snapshots_user_account_date_asset_uq UNIQUE (user_id, account_id, date, asset_symbol)
);
CREATE INDEX daily_holding_snapshots_user_date_idx ON daily_holding_snapshots (user_id, date);

-- ---------- Triggers de propiedad ----------

-- La cuenta de una foto de holding debe ser del mismo usuario (las claves foráneas no pasan por RLS).
CREATE TRIGGER daily_holding_snapshots_assert_account_owner
  BEFORE INSERT OR UPDATE OF account_id, user_id ON daily_holding_snapshots
  FOR EACH ROW EXECUTE FUNCTION assert_referenced_accounts_owned('account_id');

-- ---------- Row Level Security ----------

ALTER TABLE daily_holding_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_holding_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY daily_holding_snapshots_isolation ON daily_holding_snapshots
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

-- Lino: rol de aplicación sin BYPASSRLS para que RLS aplique de verdad.
-- El rol dueño de las migraciones puede saltarse RLS; lino_app no. La app debe conectarse
-- como un rol que sea miembro de lino_app (o usar SET ROLE lino_app en cada transacción).
-- En Neon, este rol se queda NOLOGIN aquí; el LOGIN se habilita aparte, con contraseña fuera del repo.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lino_app') THEN
    CREATE ROLE lino_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO lino_app;

-- Tablas de la app. _lino_migrations queda fuera: la app no debe tocar el registro de migraciones.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  users,
  sessions,
  auth_accounts,
  verifications,
  fx_rates,
  asset_prices,
  oauth_clients,
  user_settings,
  accounts,
  cdts,
  transactions,
  daily_snapshots,
  daily_account_snapshots,
  daily_holding_snapshots,
  audit_logs,
  mcp_tokens,
  mcp_pending_writes,
  oauth_grants,
  oauth_authorization_codes,
  oauth_tokens,
  integration_credentials,
  account_holdings
TO lino_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO lino_app;

-- Funciones SECURITY DEFINER que corren antes de conocer al usuario.
GRANT EXECUTE ON FUNCTION resolve_mcp_token(text) TO lino_app;
GRANT EXECUTE ON FUNCTION consume_oauth_code(text) TO lino_app;
GRANT EXECUTE ON FUNCTION resolve_oauth_access_token(text) TO lino_app;
GRANT EXECUTE ON FUNCTION rotate_oauth_refresh_token(text, text) TO lino_app;
GRANT EXECUTE ON FUNCTION revoke_oauth_token(text) TO lino_app;

-- oauth_revoke_grants solo la llaman las funciones del dueño. Sin permiso para lino_app ni PUBLIC.
REVOKE ALL ON FUNCTION oauth_revoke_grants(uuid[]) FROM lino_app;

-- Tablas y secuencias que se creen en migraciones futuras, hechas por el mismo rol dueño.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lino_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO lino_app;

-- Lino: OAuth 2.1 para el servidor MCP (M3).
-- Servidor de autorización mínimo: clientes dinámicos (RFC 7591), códigos con PKCE S256,
-- tokens opacos con rotación de refresh y revocación (RFC 7009). Solo se guardan hashes.
-- Las tablas por usuario tienen RLS. Las operaciones que ocurren antes de conocer al usuario
-- (canjear código, autenticar token, rotar refresh, revocar) van por funciones SECURITY DEFINER.

-- ---------- Clientes registrados (global, sin user_id) ----------

CREATE TABLE oauth_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL UNIQUE,
  client_secret_hash text,
  client_name text NOT NULL,
  redirect_uris text[] NOT NULL,
  token_endpoint_auth_method text DEFAULT 'none' NOT NULL,
  grant_types text[] NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT oauth_clients_auth_method_check CHECK (
    token_endpoint_auth_method IN ('none', 'client_secret_post', 'client_secret_basic')
  ),
  -- Un cliente público no tiene secreto; uno confidencial siempre lo tiene.
  CONSTRAINT oauth_clients_secret_check CHECK (
    (token_endpoint_auth_method = 'none') = (client_secret_hash IS NULL)
  ),
  CONSTRAINT oauth_clients_redirect_uris_check CHECK (cardinality(redirect_uris) >= 1)
);

-- ---------- Grants: un cliente autorizado por un usuario ----------

CREATE TABLE oauth_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id text NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
  scopes text[] NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT oauth_grants_scopes_check CHECK (
    cardinality(scopes) >= 1 AND scopes <@ ARRAY['lino:read', 'lino:write']::text[]
  )
);
CREATE UNIQUE INDEX oauth_grants_user_client_uq ON oauth_grants (user_id, client_id);
CREATE INDEX oauth_grants_user_created_idx ON oauth_grants (user_id, created_at DESC);

-- ---------- Códigos de autorización (de un solo uso) ----------

CREATE TABLE oauth_authorization_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  scopes text[] NOT NULL,
  code_challenge text NOT NULL,
  resource text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL
);

-- ---------- Tokens opacos: un access y, si aplica, un refresh por fila ----------

CREATE TABLE oauth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  access_token_hash text NOT NULL UNIQUE,
  refresh_token_hash text UNIQUE,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  -- Código que originó la cadena de tokens. Permite revocar lo emitido si el código se reutiliza.
  authorization_code_hash text
);
CREATE INDEX oauth_tokens_grant_idx ON oauth_tokens (grant_id);
CREATE INDEX oauth_tokens_code_hash_idx ON oauth_tokens (authorization_code_hash)
  WHERE authorization_code_hash IS NOT NULL;

-- ---------- Row Level Security ----------

ALTER TABLE oauth_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY oauth_grants_isolation ON oauth_grants
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE oauth_authorization_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_authorization_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY oauth_authorization_codes_isolation ON oauth_authorization_codes
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE oauth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY oauth_tokens_isolation ON oauth_tokens
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

-- ---------- Funciones previas a conocer al usuario ----------
-- Corren como dueño (que tiene BYPASSRLS, igual que resolve_mcp_token) y hacen lo mínimo.

-- Revoca tokens y grants indicados. Solo la llaman las funciones de abajo.
CREATE OR REPLACE FUNCTION oauth_revoke_grants(p_grant_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE oauth_tokens SET revoked_at = now()
  WHERE grant_id = ANY (p_grant_ids) AND revoked_at IS NULL;
  UPDATE oauth_grants SET revoked_at = now()
  WHERE id = ANY (p_grant_ids) AND revoked_at IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION oauth_revoke_grants(uuid[]) FROM PUBLIC;

-- Canjea un código: lo marca como usado si está vigente y devuelve su fila.
-- Si ya estaba usado, es un reuso (posible robo): revoca lo emitido con ese código y no devuelve nada.
-- Si expiró o no existe, no devuelve nada y no cambia nada.
CREATE OR REPLACE FUNCTION consume_oauth_code(p_code_hash text)
RETURNS SETOF oauth_authorization_codes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  c oauth_authorization_codes%ROWTYPE;
BEGIN
  SELECT * INTO c FROM oauth_authorization_codes WHERE code_hash = p_code_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF c.used_at IS NOT NULL THEN
    PERFORM oauth_revoke_grants(ARRAY(
      SELECT DISTINCT t.grant_id FROM oauth_tokens t WHERE t.authorization_code_hash = p_code_hash
    ));
    RETURN;
  END IF;

  IF c.expires_at <= now() THEN
    RETURN;
  END IF;

  UPDATE oauth_authorization_codes SET used_at = now() WHERE id = c.id;
  c.used_at := now();
  RETURN NEXT c;
END;
$$;

-- Autentica un access token. Devuelve el grant, el usuario y el nombre del cliente
-- si el token no está revocado ni vencido y el grant sigue activo. Actualiza last_used_at.
CREATE OR REPLACE FUNCTION resolve_oauth_access_token(p_access_token_hash text)
RETURNS TABLE (grant_id uuid, user_id text, client_name text, scopes text[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  UPDATE oauth_grants g
  SET last_used_at = now()
  FROM oauth_tokens t, oauth_clients c
  WHERE c.client_id = g.client_id
    AND t.access_token_hash = p_access_token_hash
    AND t.grant_id = g.id
    AND t.revoked_at IS NULL
    AND t.access_expires_at > now()
    AND g.revoked_at IS NULL
  RETURNING g.id, g.user_id, c.client_name, g.scopes;
END;
$$;

-- Rota un refresh token: lo revoca (con su access) y devuelve grant, usuario y código de origen.
-- El cliente que llama debe ser el dueño del grant. Si el refresh ya estaba revocado,
-- se revoca el grant entero y no se devuelve nada. El llamador inserta el par nuevo
-- dentro de la misma transacción.
CREATE OR REPLACE FUNCTION rotate_oauth_refresh_token(p_refresh_token_hash text, p_client_id text)
RETURNS TABLE (grant_id uuid, user_id text, authorization_code_hash text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  t oauth_tokens%ROWTYPE;
  g_client_id text;
  g_revoked_at timestamptz;
BEGIN
  SELECT ot.* INTO t FROM oauth_tokens ot
  WHERE ot.refresh_token_hash = p_refresh_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT og.client_id, og.revoked_at INTO g_client_id, g_revoked_at
  FROM oauth_grants og WHERE og.id = t.grant_id;
  IF g_client_id IS DISTINCT FROM p_client_id THEN
    RETURN;
  END IF;

  -- Refresh ya rotado o revocado: posible robo. Se revoca el grant completo.
  IF t.revoked_at IS NOT NULL THEN
    PERFORM oauth_revoke_grants(ARRAY[t.grant_id]);
    RETURN;
  END IF;

  IF g_revoked_at IS NOT NULL OR t.refresh_expires_at IS NULL OR t.refresh_expires_at <= now() THEN
    RETURN;
  END IF;

  UPDATE oauth_tokens SET revoked_at = now() WHERE id = t.id;
  RETURN QUERY SELECT t.grant_id, t.user_id, t.authorization_code_hash;
END;
$$;

-- Revoca el grant del access o del refresh presentado. Si no existe, no hace nada.
CREATE OR REPLACE FUNCTION revoke_oauth_token(p_token_hash text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  PERFORM oauth_revoke_grants(ARRAY(
    SELECT t.grant_id FROM oauth_tokens t
    WHERE t.access_token_hash = p_token_hash OR t.refresh_token_hash = p_token_hash
  ));
END;
$$;

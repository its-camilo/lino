-- Lino: servidor MCP propio (M2).
-- Tokens personales con scopes y escrituras pendientes de confirmación.
-- Las tablas tienen RLS: user_id debe coincidir con app.current_user_id.

-- ---------- Tokens MCP ----------

CREATE TABLE mcp_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label text NOT NULL,
  token_prefix text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT mcp_tokens_scopes_check CHECK (
    cardinality(scopes) >= 1 AND scopes <@ ARRAY['lino:read', 'lino:write']::text[]
  )
);
CREATE INDEX mcp_tokens_user_created_idx ON mcp_tokens (user_id, created_at DESC);

-- ---------- Escrituras pendientes (MCP y asistente) ----------

CREATE TABLE mcp_pending_writes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_id uuid REFERENCES mcp_tokens (id) ON DELETE SET NULL,
  actor_type text NOT NULL,
  actor_label text NOT NULL,
  tool_name text NOT NULL,
  input_json jsonb NOT NULL,
  summary text NOT NULL,
  idempotency_key text NOT NULL,
  status text DEFAULT 'pending' NOT NULL,
  audit_log_id uuid REFERENCES audit_logs (id) ON DELETE SET NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  decided_at timestamptz,
  CONSTRAINT mcp_pending_writes_actor_type_check CHECK (actor_type IN ('mcp_client', 'gemini_assistant')),
  CONSTRAINT mcp_pending_writes_status_check CHECK (status IN ('pending', 'approved', 'rejected'))
);
CREATE UNIQUE INDEX mcp_pending_writes_user_idempotency_uq
  ON mcp_pending_writes (user_id, idempotency_key);
CREATE INDEX mcp_pending_writes_user_status_idx
  ON mcp_pending_writes (user_id, status, created_at DESC);

-- ---------- Bitácora ----------

CREATE INDEX audit_logs_user_created_idx ON audit_logs (user_id, created_at DESC);

-- ---------- Row Level Security ----------

ALTER TABLE mcp_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY mcp_tokens_isolation ON mcp_tokens
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

ALTER TABLE mcp_pending_writes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_pending_writes FORCE ROW LEVEL SECURITY;
CREATE POLICY mcp_pending_writes_isolation ON mcp_pending_writes
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

-- Autenticación del Bearer en /api/mcp. Antes de fijar app.current_user_id no hay
-- usuario, así que la función corre como dueño y se salta RLS.
-- Requiere que el rol dueño tenga BYPASSRLS, porque FORCE RLS también afecta al dueño.
-- Solo busca por hash y devuelve el usuario del token activo.
CREATE OR REPLACE FUNCTION resolve_mcp_token(p_token_hash text)
RETURNS TABLE (id uuid, user_id text, label text, scopes text[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE mcp_tokens t
  SET last_used_at = now()
  WHERE t.token_hash = p_token_hash
    AND t.revoked_at IS NULL
  RETURNING t.id, t.user_id, t.label, t.scopes;
END;
$$;

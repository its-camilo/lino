-- Lino: cliente público nativo para la app iOS. Aditiva: no cambia tablas existentes.
-- La app usa ASWebAuthenticationSession con PKCE (S256) y no guarda secretos: token_endpoint_auth_method = 'none'.
-- El cliente se registra aquí, fijo. POST /api/oauth/register genera client_id aleatorios, así que no puede crearlo.

INSERT INTO oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method, grant_types)
VALUES (
  'lino-ios',
  'Lino para iOS',
  ARRAY['com.itscamilo.lino:/callback'],
  'none',
  ARRAY['authorization_code', 'refresh_token']
)
ON CONFLICT (client_id) DO NOTHING;

-- Autentica un access token de la app iOS y devuelve su usuario, solo si el grant es de 'lino-ios',
-- tiene ambos scopes y sigue activo. Actualiza last_used_at. Sin fila, no devuelve nada.
CREATE OR REPLACE FUNCTION resolve_ios_oauth_session(p_access_token_hash text)
RETURNS TABLE (user_id text, email text, name text, image text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  UPDATE oauth_grants g
  SET last_used_at = now()
  FROM oauth_tokens t, users u
  WHERE g.client_id = 'lino-ios'
    AND t.access_token_hash = p_access_token_hash
    AND t.grant_id = g.id
    AND t.revoked_at IS NULL
    AND t.access_expires_at > now()
    AND g.revoked_at IS NULL
    AND g.scopes @> ARRAY['lino:read', 'lino:write']::text[]
    AND u.id = g.user_id
  RETURNING u.id, u.email, u.name, u.image;
END;
$$;

GRANT EXECUTE ON FUNCTION resolve_ios_oauth_session(text) TO lino_app;

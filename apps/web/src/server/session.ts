import { sql } from "drizzle-orm";
import { getDb } from "@lino/db";
import { getAuth } from "./auth";
import { parseAllowedEmails, isEmailAllowed } from "./allowlist";
import { env, isAuthConfigured } from "./env";
import { readBearerToken } from "./mcp/bearer";
import { ACCESS_TOKEN_PREFIX } from "./oauth/config";
import { sha256Hex } from "./oauth/crypto";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
}

// Credencial del encabezado Authorization. "none" = no hay Bearer; "invalid" = hay Bearer pero
// no es un token de acceso de Lino (lino_at_). Con "invalid" no se usa la cookie.
export type AuthorizationCredential =
  | { kind: "none" }
  | { kind: "access"; token: string }
  | { kind: "invalid" };

export function parseAuthorizationCredential(authorization: string | null): AuthorizationCredential {
  if (authorization === null || !/^Bearer(\s|$)/i.test(authorization.trim())) return { kind: "none" };

  const token = readBearerToken(authorization);
  if (token === null || !token.startsWith(ACCESS_TOKEN_PREFIX)) return { kind: "invalid" };
  return { kind: "access", token };
}

// Usuario de un token de acceso de la app iOS. Revalida la lista de correos permitidos igual que auth.ts.
async function getIosSessionUser(rawToken: string): Promise<SessionUser | null> {
  const result = await getDb().execute<{ user_id: string; email: string; name: string; image: string | null }>(
    sql`SELECT user_id, email, name, image FROM resolve_ios_oauth_session(${sha256Hex(rawToken)})`,
  );
  const row = result.rows[0];
  if (!row) return null;
  if (!isEmailAllowed(row.email, parseAllowedEmails(env("AUTH_ALLOWED_EMAILS")))) return null;

  return { id: row.user_id, email: row.email, name: row.name, image: row.image ?? null };
}

// Devuelve el usuario de la sesión o null. Sin auth configurado, no hay sesión.
// Un Bearer de la app iOS usa solo su token. Cualquier otro Bearer falla sin probar la cookie.
export async function getSessionUser(requestHeaders: Headers): Promise<SessionUser | null> {
  if (!isAuthConfigured()) return null;

  const credential = parseAuthorizationCredential(requestHeaders.get("authorization"));
  if (credential.kind === "invalid") return null;
  if (credential.kind === "access") return getIosSessionUser(credential.token);

  const result = await getAuth().api.getSession({ headers: requestHeaders });
  if (!result) return null;

  const { user } = result;
  return { id: user.id, email: user.email, name: user.name, image: user.image ?? null };
}

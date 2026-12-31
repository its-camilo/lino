import type { McpScope } from "@lino/contracts";
import { type Db, oauthAuthorizationCodes, oauthGrants, withUserContext } from "@lino/db";
import { normalizeScopes } from "../mcp/scopes";
import { AUTH_CODE_TTL_SECONDS, isMcpResource, isMcpScope, parseRequestedScopes } from "./config";
import { type OAuthClientRecord, findOAuthClient } from "./clients";
import { generateSecret, isValidCodeChallenge, sha256Hex } from "./crypto";

// Parámetros de /oauth/authorize que viajan en el formulario de consentimiento.
export const AUTHORIZE_PARAMS = [
  "client_id",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
] as const;

export interface AuthorizeUser {
  id: string;
  name: string;
  email: string;
}

export interface ValidAuthorizeRequest {
  client: OAuthClientRecord;
  redirectUri: string;
  state: string | null;
  scopes: McpScope[];
  codeChallenge: string;
  resource: string | null;
}

// fatal: no se puede redirigir (cliente o redirect_uri no válidos). Se muestra una página de error.
// Si no es fatal, el error se devuelve al redirect_uri, que ya está verificado.
export type AuthorizeCheck =
  | { ok: true; request: ValidAuthorizeRequest }
  | { ok: false; fatal: true; message: string }
  | { ok: false; fatal: false; redirectUri: string; state: string | null; error: string; description: string };

export interface ConsentView {
  clientName: string;
  user: { name: string; email: string };
  requested: McpScope[];
  // Parámetros originales, para que la decisión los revalide.
  fields: Array<{ name: string; value: string }>;
}

export type AuthorizePageResult =
  | { kind: "error"; message: string }
  | { kind: "redirect"; location: string }
  | { kind: "consent"; view: ConsentView };

// Añade pares al redirect_uri. Ya se verificó que el redirect_uri está registrado.
export function buildRedirect(redirectUri: string, params: Array<[string, string | null]>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of params) {
    if (value !== null) url.searchParams.set(name, value);
  }
  return url.toString();
}

// Valida la solicitud de autorización. Primero cliente y redirect_uri: sin ellos no se redirige.
export async function checkAuthorizeRequest(db: Db, query: URLSearchParams, origin: string): Promise<AuthorizeCheck> {
  const clientId = query.get("client_id");
  if (!clientId) return { ok: false, fatal: true, message: "Falta el identificador de la aplicación." };

  const client = await findOAuthClient(db, clientId);
  if (!client) return { ok: false, fatal: true, message: "Esta aplicación no está registrada en Lino." };

  const redirectUri = query.get("redirect_uri");
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return {
      ok: false,
      fatal: true,
      message: "La dirección de regreso no coincide con las que registró la aplicación.",
    };
  }

  const state = query.get("state");
  const fail = (error: string, description: string): AuthorizeCheck => ({
    ok: false,
    fatal: false,
    redirectUri,
    state,
    error,
    description,
  });

  if (query.get("response_type") !== "code") {
    return fail("unsupported_response_type", "Solo se admite response_type=code.");
  }

  const codeChallenge = query.get("code_challenge");
  if (!codeChallenge || !isValidCodeChallenge(codeChallenge)) {
    return fail("invalid_request", "Falta code_challenge (PKCE) válido.");
  }
  if (query.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "code_challenge_method debe ser S256.");
  }

  const resource = query.get("resource");
  if (resource !== null && !isMcpResource(resource, origin)) {
    return fail("invalid_target", "El recurso pedido no es el MCP de Lino.");
  }

  const scopes = parseRequestedScopes(query.get("scope"));
  if (!scopes) return fail("invalid_scope", "Hay un permiso que Lino no ofrece.");

  return {
    ok: true,
    request: { client, redirectUri, state, scopes, codeChallenge, resource },
  };
}

function errorLocation(check: Extract<AuthorizeCheck, { fatal: false }>, origin: string): string {
  return buildRedirect(check.redirectUri, [
    ["error", check.error],
    ["error_description", check.description],
    ["state", check.state],
    ["iss", origin],
  ]);
}

// Qué mostrar en GET /oauth/authorize: error, login con retorno o pantalla de consentimiento.
export async function resolveAuthorizePage(
  db: Db,
  input: { query: URLSearchParams; origin: string; user: AuthorizeUser | null },
): Promise<AuthorizePageResult> {
  const check = await checkAuthorizeRequest(db, input.query, input.origin);
  if (!check.ok) {
    if (check.fatal) return { kind: "error", message: check.message };
    return { kind: "redirect", location: errorLocation(check, input.origin) };
  }

  const authorizePath = `/oauth/authorize?${input.query.toString()}`;
  if (!input.user) {
    return { kind: "redirect", location: `/login?next=${encodeURIComponent(authorizePath)}` };
  }

  const fields = AUTHORIZE_PARAMS.flatMap((name) => {
    const value = input.query.get(name);
    return value === null ? [] : [{ name, value }];
  });
  return {
    kind: "consent",
    view: {
      clientName: check.request.client.clientName,
      user: { name: input.user.name, email: input.user.email },
      requested: check.request.scopes,
      fields,
    },
  };
}

// Procesa la decisión del formulario de consentimiento. Devuelve a dónde redirigir.
// Cualquier envío que no pase la verificación de origen o de sesión vuelve a GET /oauth/authorize.
export async function resolveConsentDecision(
  db: Db,
  input: { form: URLSearchParams; origin: string; originHeader: string | null; user: AuthorizeUser | null },
): Promise<string> {
  const query = new URLSearchParams();
  for (const name of AUTHORIZE_PARAMS) {
    const value = input.form.get(name);
    if (value !== null) query.set(name, value);
  }
  const back = `/oauth/authorize?${query.toString()}`;

  // Protección CSRF: el Origin del envío debe ser el mismo origen de la app.
  if (!input.user || input.originHeader !== input.origin) return back;

  const check = await checkAuthorizeRequest(db, query, input.origin);
  if (!check.ok) return check.fatal ? back : errorLocation(check, input.origin);

  const request = check.request;
  const deny = () =>
    buildRedirect(request.redirectUri, [
      ["error", "access_denied"],
      ["error_description", "La persona usuaria no autorizó el acceso."],
      ["state", request.state],
      ["iss", input.origin],
    ]);

  if (input.form.get("decision") !== "allow") return deny();

  // Solo se conceden permisos que el cliente pidió. Lo que el formulario agregue se descarta.
  const chosen = input.form.getAll("allow_scope").filter(isMcpScope);
  const scopes = normalizeScopes(request.scopes.filter((scope) => chosen.includes(scope)));
  if (scopes.length === 0) return deny();

  const code = generateSecret();
  const user = input.user;
  await withUserContext(db, user.id, async (tx) => {
    await tx
      .insert(oauthGrants)
      .values({ userId: user.id, clientId: request.client.clientId, scopes })
      .onConflictDoUpdate({
        target: [oauthGrants.userId, oauthGrants.clientId],
        set: { scopes, revokedAt: null, createdAt: new Date() },
      });

    await tx.insert(oauthAuthorizationCodes).values({
      codeHash: sha256Hex(code),
      clientId: request.client.clientId,
      userId: user.id,
      redirectUri: request.redirectUri,
      scopes,
      codeChallenge: request.codeChallenge,
      resource: request.resource,
      expiresAt: new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000),
    });
  });

  return buildRedirect(request.redirectUri, [
    ["code", code],
    ["state", request.state],
    ["iss", input.origin],
  ]);
}

import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "@lino/contracts";
import { type Db, type DbTransaction, oauthGrants, oauthTokens, setUserContext } from "@lino/db";
import type { McpPrincipal } from "../mcp-tokens";
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_SECONDS,
  normalizeResource,
  parseRequestedScopes,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_SECONDS,
  isMcpScope,
} from "./config";
import { type OAuthClientRecord, authenticateTokenClient } from "./clients";
import { generateOpaqueToken, sha256Hex, verifyPkceS256 } from "./crypto";
import { CORS_HEADERS, oauthError, oauthJson, readParams } from "./http";

type Outcome =
  | { ok: true; body: TokenBody }
  | { ok: false; status: number; error: string; description: string };

interface TokenBody {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

// Validación en la frontera con Zod. Las dos formas del grant se distinguen por grant_type.
const AuthorizationCodeRequest = z.object({
  grant_type: z.literal("authorization_code"),
  code: z.string().min(1).max(512),
  redirect_uri: z.string().min(1).max(2048),
  code_verifier: z.string(),
  resource: z.string().max(2048).optional(),
});

const RefreshTokenRequest = z.object({
  grant_type: z.literal("refresh_token"),
  refresh_token: z.string().min(1).max(512),
  scope: z.string().max(256).optional(),
});

const fail = (status: number, error: string, description: string): Outcome => ({
  ok: false,
  status,
  error,
  description,
});

// Lanza esto dentro de una transacción para revertirla y devolver la respuesta indicada.
class RollbackWith extends Error {
  constructor(readonly outcome: Outcome) {
    super(outcome.ok ? "ok" : outcome.error);
  }
}

// Emite un access y un refresh opacos para un grant. Solo se guardan los hashes.
async function issueTokens(
  tx: DbTransaction,
  grantId: string,
  userId: string,
  authorizationCodeHash: string | null,
): Promise<{ accessToken: string; refreshToken: string }> {
  const accessToken = generateOpaqueToken(ACCESS_TOKEN_PREFIX);
  const refreshToken = generateOpaqueToken(REFRESH_TOKEN_PREFIX);
  const now = Date.now();

  await tx.insert(oauthTokens).values({
    grantId,
    userId,
    accessTokenHash: sha256Hex(accessToken),
    refreshTokenHash: sha256Hex(refreshToken),
    accessExpiresAt: new Date(now + ACCESS_TOKEN_TTL_SECONDS * 1000),
    refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_SECONDS * 1000),
    authorizationCodeHash,
  });
  return { accessToken, refreshToken };
}

function tokenBody(tokens: { accessToken: string; refreshToken: string }, scopes: string[]): TokenBody {
  return {
    access_token: tokens.accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: tokens.refreshToken,
    scope: scopes.filter(isMcpScope).join(" "),
  };
}

// Canje de código (authorization_code). El código se consume al principio: aunque la verificación
// posterior falle, no puede volver a usarse. Por eso esas fallas se devuelven sin revertir.
async function exchangeCode(
  db: Db,
  client: OAuthClientRecord,
  input: z.infer<typeof AuthorizationCodeRequest>,
): Promise<Outcome> {
  return db.transaction(async (tx): Promise<Outcome> => {
    const result = await tx.execute<{
      client_id: string;
      user_id: string;
      redirect_uri: string;
      code_challenge: string;
      resource: string | null;
    }>(sql`SELECT client_id, user_id, redirect_uri, code_challenge, resource FROM consume_oauth_code(${sha256Hex(input.code)})`);
    const row = result.rows[0];
    if (!row) return fail(400, "invalid_grant", "El código no es válido, ya se usó o venció.");

    if (row.client_id !== client.clientId) {
      return fail(400, "invalid_grant", "El código no fue emitido para este cliente.");
    }
    if (row.redirect_uri !== input.redirect_uri) {
      return fail(400, "invalid_grant", "redirect_uri no coincide con el de la autorización.");
    }
    if (!verifyPkceS256(input.code_verifier, row.code_challenge)) {
      return fail(400, "invalid_grant", "code_verifier no coincide con el code_challenge.");
    }
    if (input.resource !== undefined) {
      const expected = row.resource === null ? null : normalizeResource(row.resource);
      if (expected === null || normalizeResource(input.resource) !== expected) {
        return fail(400, "invalid_target", "resource no coincide con el de la autorización.");
      }
    }

    await setUserContext(tx, row.user_id);
    const [grant] = await tx
      .select({ id: oauthGrants.id, scopes: oauthGrants.scopes })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.userId, row.user_id),
          eq(oauthGrants.clientId, client.clientId),
          isNull(oauthGrants.revokedAt),
        ),
      )
      .limit(1);
    if (!grant) return fail(400, "invalid_grant", "La autorización ya no está activa.");

    const tokens = await issueTokens(tx, grant.id, row.user_id, sha256Hex(input.code));
    return { ok: true, body: tokenBody(tokens, grant.scopes) };
  });
}

// Rotación de refresh (refresh_token). El par anterior queda revocado y se emite uno nuevo.
// Si el scope pedido no está en el grant, se revierte la rotación: la solicitud no debe gastar el refresh.
async function rotateRefresh(
  db: Db,
  client: OAuthClientRecord,
  input: z.infer<typeof RefreshTokenRequest>,
): Promise<Outcome> {
  try {
    return await db.transaction(async (tx): Promise<Outcome> => {
      const result = await tx.execute<{
        grant_id: string;
        user_id: string;
        authorization_code_hash: string | null;
      }>(sql`SELECT grant_id, user_id, authorization_code_hash FROM rotate_oauth_refresh_token(${sha256Hex(input.refresh_token)}, ${client.clientId})`);
      const row = result.rows[0];
      if (!row) return fail(400, "invalid_grant", "El refresh token no es válido, ya se usó o venció.");

      await setUserContext(tx, row.user_id);
      const [grant] = await tx
        .select({ scopes: oauthGrants.scopes })
        .from(oauthGrants)
        .where(eq(oauthGrants.id, row.grant_id))
        .limit(1);
      if (!grant) throw new RollbackWith(fail(400, "invalid_grant", "La autorización ya no está activa."));

      if (input.scope !== undefined && input.scope.trim() !== "") {
        const requested = parseRequestedScopes(input.scope);
        const allowed = requested !== null && requested.every((scope) => grant.scopes.includes(scope));
        if (!allowed) throw new RollbackWith(fail(400, "invalid_scope", "El scope no puede ser mayor que el autorizado."));
      }

      const tokens = await issueTokens(tx, row.grant_id, row.user_id, row.authorization_code_hash);
      return { ok: true, body: tokenBody(tokens, grant.scopes) };
    });
  } catch (error) {
    if (error instanceof RollbackWith) return error.outcome;
    throw error;
  }
}

// Lee el contenido de la petición como formulario o JSON y valida el grant.
export async function handleTokenRequest(db: Db, request: Request): Promise<Response> {
  try {
    const params = await readParams(request);
    if (!params) return oauthError(400, "invalid_request", "El cuerpo debe ser un formulario o JSON válido.");

    const grantType = params["grant_type"];
    if (grantType !== "authorization_code" && grantType !== "refresh_token") {
      return oauthError(400, "unsupported_grant_type", "grant_type no soportado.");
    }

    const auth = await authenticateTokenClient(db, params, request.headers.get("authorization"));
    if (!auth.ok) return auth.response;
    const { client } = auth;
    if (!client.grantTypes.includes(grantType)) {
      return oauthError(400, "unauthorized_client", "El cliente no puede usar este grant_type.");
    }

    if (grantType === "authorization_code") {
      const parsed = AuthorizationCodeRequest.safeParse(params);
      if (!parsed.success) return oauthError(400, "invalid_request", "Faltan parámetros del código.");
      if (!CODE_VERIFIER_PATTERN.test(parsed.data.code_verifier)) {
        return oauthError(400, "invalid_grant", "code_verifier no tiene un formato válido.");
      }
      return respond(await exchangeCode(db, client, parsed.data));
    }

    const parsed = RefreshTokenRequest.safeParse(params);
    if (!parsed.success) return oauthError(400, "invalid_request", "Falta refresh_token.");
    return respond(await rotateRefresh(db, client, parsed.data));
  } catch (error) {
    console.error("Error no controlado en el token endpoint:", error instanceof Error ? error.message : "desconocido");
    return oauthError(500, "server_error", "Error interno del servidor.");
  }
}

function respond(outcome: Outcome): Response {
  if (outcome.ok) return oauthJson(200, outcome.body);
  return oauthError(outcome.status, outcome.error, outcome.description);
}

// RFC 7009. Revoca el grant del token presentado. Responde 200 aunque el token no exista.
export async function handleRevocationRequest(db: Db, request: Request): Promise<Response> {
  try {
    const params = await readParams(request);
    if (!params) return oauthError(400, "invalid_request", "El cuerpo debe ser un formulario o JSON válido.");
    const token = params["token"];
    if (!token) return oauthError(400, "invalid_request", "Falta token.");

    await db.execute(sql`SELECT revoke_oauth_token(${sha256Hex(token)})`);
    return new Response(null, { status: 200, headers: { ...CORS_HEADERS, "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Error no controlado en la revocación:", error instanceof Error ? error.message : "desconocido");
    return oauthError(500, "server_error", "Error interno del servidor.");
  }
}

// Autentica un access token OAuth para /api/mcp. Devuelve null si no existe, está revocado,
// venció o su grant fue revocado. Para OAuth, tokenId es null y la etiqueta es el nombre del cliente.
export async function authenticateOAuthAccessToken(db: Db, rawToken: string): Promise<McpPrincipal | null> {
  const result = await db.execute<{ grant_id: string; user_id: string; client_name: string; scopes: string[] }>(
    sql`SELECT grant_id, user_id, client_name, scopes FROM resolve_oauth_access_token(${sha256Hex(rawToken)})`,
  );
  const row = result.rows[0];
  if (!row) return null;

  return {
    tokenId: null,
    userId: row.user_id,
    label: row.client_name,
    scopes: row.scopes.filter(isMcpScope),
  };
}

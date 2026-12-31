import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "@lino/contracts";
import { type Db, oauthClients } from "@lino/db";
import { DEFAULT_CLIENT_NAME } from "./config";
import { generateSecret, constantTimeEqualText, sha256Hex } from "./crypto";
import { oauthError, oauthJson } from "./http";
import { isAllowedRedirectUri, MAX_REDIRECT_URI_LENGTH } from "./redirect-uri";

export type TokenEndpointAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface OAuthClientRecord {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  clientSecretHash: string | null;
  grantTypes: string[];
}

const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;
const MAX_REDIRECT_URIS = 10;

// Metadatos de registro (RFC 7591). Los campos desconocidos se ignoran.
const RegisterClientSchema = z.object({
  client_name: z.string().trim().max(100, "client_name no puede pasar de 100 caracteres").optional(),
  redirect_uris: z
    .array(
      z
        .string()
        .max(MAX_REDIRECT_URI_LENGTH, "redirect_uri demasiado larga")
        .refine(isAllowedRedirectUri, "redirect_uri no permitida: usa https, http solo en localhost, o un esquema propio"),
    )
    .min(1, "Falta al menos un redirect_uri")
    .max(MAX_REDIRECT_URIS, "Demasiados redirect_uris"),
  token_endpoint_auth_method: z.enum(AUTH_METHODS).optional(),
  grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).min(1).optional(),
  response_types: z.array(z.literal("code")).min(1).optional(),
});

function toRecord(row: typeof oauthClients.$inferSelect): OAuthClientRecord {
  return {
    clientId: row.clientId,
    clientName: row.clientName,
    redirectUris: row.redirectUris,
    tokenEndpointAuthMethod: row.tokenEndpointAuthMethod as TokenEndpointAuthMethod,
    clientSecretHash: row.clientSecretHash,
    grantTypes: row.grantTypes,
  };
}

export async function findOAuthClient(db: Db, clientId: string): Promise<OAuthClientRecord | null> {
  const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1);
  return row ? toRecord(row) : null;
}

// Comprueba el secreto de un cliente confidencial. Un cliente público nunca lo tiene.
export function clientSecretMatches(client: OAuthClientRecord, presented: string): boolean {
  if (client.clientSecretHash === null) return false;
  return constantTimeEqualText(sha256Hex(presented), client.clientSecretHash);
}

// POST /api/oauth/register. Registro dinámico de un cliente. Responde 201 con su client_id.
export async function handleRegisterRequest(db: Db, request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return oauthError(400, "invalid_client_metadata", "El cuerpo debe ser JSON válido");
  }

  const parsed = RegisterClientSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Un URI concreto inválido es invalid_redirect_uri. Un campo ausente o mal formado no lo es.
    const isUri = issue !== undefined && issue.path.length > 1 && issue.path[0] === "redirect_uris";
    return oauthError(
      400,
      isUri ? "invalid_redirect_uri" : "invalid_client_metadata",
      issue?.message ?? "Metadatos de cliente no válidos",
    );
  }
  const input = parsed.data;

  const grantTypes = input.grant_types ?? ["authorization_code", "refresh_token"];
  if (!grantTypes.includes("authorization_code")) {
    return oauthError(400, "invalid_client_metadata", "grant_types debe incluir authorization_code");
  }

  const method: TokenEndpointAuthMethod = input.token_endpoint_auth_method ?? "none";
  const clientId = randomBytes(24).toString("base64url");
  const clientSecret = method === "none" ? null : generateSecret();
  const redirectUris = [...new Set(input.redirect_uris)];
  const clientName = input.client_name || DEFAULT_CLIENT_NAME;

  const [row] = await db
    .insert(oauthClients)
    .values({
      clientId,
      clientName,
      redirectUris,
      tokenEndpointAuthMethod: method,
      grantTypes,
      clientSecretHash: clientSecret === null ? null : sha256Hex(clientSecret),
    })
    .returning();
  if (!row) throw new Error("La inserción del cliente OAuth no devolvió filas");

  const issuedAt = Math.floor(row.createdAt.getTime() / 1000);
  return oauthJson(201, {
    client_id: clientId,
    client_id_issued_at: issuedAt,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: ["code"],
    token_endpoint_auth_method: method,
    ...(clientSecret === null ? {} : { client_secret: clientSecret, client_secret_expires_at: 0 }),
  });
}

// Credenciales en "Authorization: Basic". Devuelve "malformed" si el encabezado no se puede leer.
function parseBasicCredentials(header: string | null): { clientId: string; secret: string } | null | "malformed" {
  if (header === null || !/^Basic\s+/i.test(header)) return null;
  const decoded = Buffer.from(header.replace(/^Basic\s+/i, "").trim(), "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return "malformed";
  try {
    return {
      clientId: decodeURIComponent(decoded.slice(0, separator)),
      secret: decodeURIComponent(decoded.slice(separator + 1)),
    };
  } catch {
    return "malformed";
  }
}

export type ClientAuthResult = { ok: true; client: OAuthClientRecord } | { ok: false; response: Response };

// Identifica al cliente en el token endpoint. Acepta client_secret_basic y client_secret_post.
// Los clientes públicos se identifican solo con client_id (PKCE protege el canje).
export async function authenticateTokenClient(
  db: Db,
  params: Record<string, string>,
  authorization: string | null,
): Promise<ClientAuthResult> {
  const basic = parseBasicCredentials(authorization);
  if (basic === "malformed") {
    return {
      ok: false,
      response: oauthError(401, "invalid_client", "Encabezado Authorization mal formado", {
        "WWW-Authenticate": 'Basic realm="lino-oauth"',
      }),
    };
  }

  let clientId = params["client_id"];
  let secret = params["client_secret"];
  if (basic) {
    if (clientId !== undefined && clientId !== basic.clientId) {
      return { ok: false, response: oauthError(400, "invalid_request", "client_id no coincide con Authorization") };
    }
    clientId = basic.clientId;
    secret = basic.secret;
  }

  if (!clientId) return { ok: false, response: oauthError(400, "invalid_request", "Falta client_id") };

  const client = await findOAuthClient(db, clientId);
  if (!client) {
    return {
      ok: false,
      response: oauthError(401, "invalid_client", "Cliente no registrado", {
        "WWW-Authenticate": 'Basic realm="lino-oauth"',
      }),
    };
  }

  if (client.tokenEndpointAuthMethod !== "none") {
    if (secret === undefined || !clientSecretMatches(client, secret)) {
      return {
        ok: false,
        response: oauthError(401, "invalid_client", "Credenciales del cliente no válidas", {
          "WWW-Authenticate": 'Basic realm="lino-oauth"',
        }),
      };
    }
  }
  return { ok: true, client };
}

import type { McpScope } from "@lino/contracts";
import { normalizeScopes } from "../mcp/scopes";

// Constantes del servidor de autorización. El origen sale de cada petición, no de configuración.

export const ACCESS_TOKEN_PREFIX = "lino_at_";
export const REFRESH_TOKEN_PREFIX = "lino_rt_";
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
export const AUTH_CODE_TTL_SECONDS = 5 * 60;
export const DEFAULT_CLIENT_NAME = "Cliente MCP";

export const MCP_RESOURCE_PATH = "/api/mcp";
// offline_access se acepta por compatibilidad. Lino siempre emite refresh token.
const OFFLINE_ACCESS = "offline_access";
const LINO_SCOPES: readonly McpScope[] = ["lino:read", "lino:write"];

export function isMcpScope(value: string): value is McpScope {
  return (LINO_SCOPES as readonly string[]).includes(value);
}

// Host con nombre o IPv6 entre corchetes, y puerto opcional.
const HOST_PATTERN = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/;

// Origen público de la petición (esquema, host y puerto). Funciona en producción, preview y local.
// Usa el host de la petición y, si no hay, el de la URL. Nunca usa un valor que no sea host válido.
export function publicOrigin(headers: Headers, fallbackUrl: string): string {
  const host = headers.get("host") ?? headers.get("x-forwarded-host");
  if (!host || !HOST_PATTERN.test(host)) return new URL(fallbackUrl).origin;

  const forwarded = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = forwarded === "http" || forwarded === "https" ? forwarded : isLocal ? "http" : "https";
  return `${proto}://${host}`;
}

export function mcpResourceUrl(origin: string): string {
  return `${origin}${MCP_RESOURCE_PATH}`;
}

// RFC 8707: el recurso pedido debe ser el MCP de este origen. Se acepta la barra final.
export function isMcpResource(value: string, origin: string): boolean {
  const base = mcpResourceUrl(origin);
  return value === base || value === `${base}/`;
}

export function normalizeResource(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

// Scopes pedidos en una autorización. Sin scope (o solo offline_access) se piden ambos.
// Devuelve null si algún scope no existe.
export function parseRequestedScopes(raw: string | null): McpScope[] | null {
  const tokens = (raw ?? "").split(/\s+/).filter((token) => token !== "");
  const requested = new Set<McpScope>();
  for (const token of tokens) {
    if (isMcpScope(token)) requested.add(token);
    else if (token !== OFFLINE_ACCESS) return null;
  }
  return normalizeScopes(requested.size === 0 ? LINO_SCOPES : [...requested]);
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResourceUrl(origin),
    authorization_servers: [origin],
    scopes_supported: ["lino:read", "lino:write"],
    bearer_methods_supported: ["header"],
  };
}

const CLIENT_AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"];

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: CLIENT_AUTH_METHODS,
    revocation_endpoint_auth_methods_supported: CLIENT_AUTH_METHODS,
    scopes_supported: ["lino:read", "lino:write", OFFLINE_ACCESS],
    resource_parameter_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

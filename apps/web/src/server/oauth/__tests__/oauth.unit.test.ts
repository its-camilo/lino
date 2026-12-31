import { describe, expect, it } from "vitest";
import type { Db } from "@lino/db";
import { safeNextPath } from "@/lib/safe-next";
import { handleRegisterRequest } from "../clients";
import {
  authorizationServerMetadata,
  isMcpResource,
  mcpResourceUrl,
  parseRequestedScopes,
  protectedResourceMetadata,
  publicOrigin,
} from "../config";
import { generateOpaqueToken, pkceS256Challenge, sha256Hex, verifyPkceS256 } from "../crypto";
import { isAllowedRedirectUri } from "../redirect-uri";

// Vector de referencia del RFC 7636, apéndice B.
const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

// El registro rechaza antes de tocar la base cuando la validación falla. Por eso este db vacío basta.
const noDatabase = {} as Db;

async function register(body: unknown): Promise<Response> {
  return handleRegisterRequest(noDatabase, new Request("http://localhost/api/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

describe("redirect_uri", () => {
  it.each([
    "https://cliente.example.com/callback",
    "http://localhost:33418/callback",
    "http://127.0.0.1/cb",
    "http://[::1]:8080/cb",
    "com.ejemplo.app:/callback",
    "app:/cb",
  ])("acepta %s", (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(true);
  });

  it.each([
    ["http remoto", "http://cliente.example.com/cb"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/html,hola"],
    ["file", "file:///etc/passwd"],
    ["con fragmento", "https://cliente.example.com/cb#x"],
    ["relativa", "/callback"],
    ["solo esquema", "app:"],
    ["https sin host", "https://"],
    ["con espacio", "https://cliente.example.com/cb final"],
    ["con salto de línea", "https://cliente.example.com/\ncb"],
    ["vacía", ""],
  ])("rechaza %s", (_label, uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(false);
  });

  it("rechaza una URI de más de 2048 caracteres", () => {
    expect(isAllowedRedirectUri(`https://cliente.example.com/${"a".repeat(2100)}`)).toBe(false);
  });
});

describe("PKCE S256", () => {
  it("acepta el verificador del RFC 7636 con su challenge", () => {
    expect(pkceS256Challenge(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
    expect(verifyPkceS256(RFC_VERIFIER, RFC_CHALLENGE)).toBe(true);
  });

  it("rechaza otro verificador", () => {
    expect(verifyPkceS256(`${RFC_VERIFIER.slice(0, -1)}x`, RFC_CHALLENGE)).toBe(false);
  });

  it("no acepta el método plain: el challenge no puede ser el propio verificador", () => {
    expect(verifyPkceS256(RFC_VERIFIER, RFC_VERIFIER)).toBe(false);
  });

  it("rechaza verificadores fuera de 43 a 128 caracteres", () => {
    expect(verifyPkceS256("corto", RFC_CHALLENGE)).toBe(false);
    expect(verifyPkceS256("a".repeat(129), RFC_CHALLENGE)).toBe(false);
  });
});

describe("saneamiento de next", () => {
  it.each(["/oauth/authorize", "/oauth/authorize?client_id=abc&state=x%20y"])("acepta %s", (value) => {
    expect(safeNextPath(value)).toBe(value);
  });

  it.each([
    ["página principal", "/"],
    ["URL absoluta", "https://evil.example.com/oauth/authorize"],
    ["protocol-relative", "//evil.example.com/oauth/authorize"],
    ["otra ruta", "/perfil"],
    ["prefijo sin barra", "oauth/authorize"],
    ["ruta que empieza igual", "/oauth/authorizeevil"],
    ["subruta", "/oauth/authorize/../perfil"],
    ["barra invertida", "/oauth/authorize?x=\\\\evil"],
    ["espacio en la query", "/oauth/authorize?x=a b"],
    ["valor no textual", ["/oauth/authorize"]],
    ["nulo", null],
  ])("rechaza %s", (_label, value) => {
    expect(safeNextPath(value)).toBeNull();
  });
});

describe("scopes pedidos", () => {
  it("sin scope pide lectura y escritura", () => {
    expect(parseRequestedScopes(null)).toEqual(["lino:read", "lino:write"]);
    expect(parseRequestedScopes("   ")).toEqual(["lino:read", "lino:write"]);
  });

  it("escritura implica lectura", () => {
    expect(parseRequestedScopes("lino:write")).toEqual(["lino:read", "lino:write"]);
  });

  it("solo lectura queda en solo lectura", () => {
    expect(parseRequestedScopes("lino:read")).toEqual(["lino:read"]);
  });

  it("offline_access se acepta y no cambia los permisos", () => {
    expect(parseRequestedScopes("lino:read offline_access")).toEqual(["lino:read"]);
    expect(parseRequestedScopes("offline_access")).toEqual(["lino:read", "lino:write"]);
  });

  it("un scope desconocido invalida la solicitud", () => {
    expect(parseRequestedScopes("lino:admin")).toBeNull();
  });
});

describe("origen público y recurso", () => {
  it("usa el host y el protocolo reenviado en producción", () => {
    const headers = new Headers({ host: "lino-finanzas.vercel.app", "x-forwarded-proto": "https" });
    expect(publicOrigin(headers, "http://localhost:3000")).toBe("https://lino-finanzas.vercel.app");
  });

  it("en local usa http y el puerto del host", () => {
    const headers = new Headers({ host: "localhost:3000" });
    expect(publicOrigin(headers, "https://otro.example.com")).toBe("http://localhost:3000");
  });

  it("sin host usa el origen de la URL de respaldo", () => {
    expect(publicOrigin(new Headers(), "https://preview.example.com/x")).toBe("https://preview.example.com");
  });

  it("acepta IPv6 entre corchetes con puerto", () => {
    expect(publicOrigin(new Headers({ host: "[::1]:3000" }), "https://otro.example.com")).toBe("http://[::1]:3000");
  });

  it("ignora un host con caracteres no válidos", () => {
    const headers = new Headers({ host: "evil.com/ruta con espacios" });
    expect(publicOrigin(headers, "https://lino.example.com/x")).toBe("https://lino.example.com");
  });

  it("reconoce el MCP con y sin barra final, y rechaza otros recursos", () => {
    const origin = "https://lino.example.com";
    expect(mcpResourceUrl(origin)).toBe("https://lino.example.com/api/mcp");
    expect(isMcpResource("https://lino.example.com/api/mcp", origin)).toBe(true);
    expect(isMcpResource("https://lino.example.com/api/mcp/", origin)).toBe(true);
    expect(isMcpResource("https://otro.example.com/api/mcp", origin)).toBe(false);
    expect(isMcpResource("https://lino.example.com/api/otra", origin)).toBe(false);
  });
});

describe("metadata de descubrimiento", () => {
  it("protected resource: recurso, servidor de autorización y bearer por encabezado", () => {
    expect(protectedResourceMetadata("https://lino.example.com")).toEqual({
      resource: "https://lino.example.com/api/mcp",
      authorization_servers: ["https://lino.example.com"],
      scopes_supported: ["lino:read", "lino:write"],
      bearer_methods_supported: ["header"],
    });
  });

  it("authorization server: endpoints absolutos, S256 y auth de cliente", () => {
    const meta = authorizationServerMetadata("https://lino.example.com");
    expect(meta.issuer).toBe("https://lino.example.com");
    expect(meta.authorization_endpoint).toBe("https://lino.example.com/oauth/authorize");
    expect(meta.token_endpoint).toBe("https://lino.example.com/api/oauth/token");
    expect(meta.registration_endpoint).toBe("https://lino.example.com/api/oauth/register");
    expect(meta.revocation_endpoint).toBe("https://lino.example.com/api/oauth/revoke");
    expect(meta.response_types_supported).toEqual(["code"]);
    expect(meta.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
    expect(meta.token_endpoint_auth_methods_supported).toEqual(["none", "client_secret_post", "client_secret_basic"]);
    expect(meta.scopes_supported).toEqual(["lino:read", "lino:write", "offline_access"]);
  });
});

describe("validación del registro (sin base de datos)", () => {
  it("una redirect_uri http remota da invalid_redirect_uri", async () => {
    const res = await register({ redirect_uris: ["http://cliente.example.com/cb"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("sin redirect_uris da invalid_client_metadata", async () => {
    const res = await register({ client_name: "Sin URIs" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_client_metadata" });
  });

  it("un nombre de más de 100 caracteres se rechaza", async () => {
    const res = await register({ client_name: "x".repeat(101), redirect_uris: ["https://a.example.com/cb"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_client_metadata" });
  });

  it("un cuerpo que no es JSON se rechaza con formato RFC 7591", async () => {
    const res = await register("{no es json");
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error_description");
  });

  it("un cliente sin authorization_code en grant_types se rechaza", async () => {
    const res = await register({ redirect_uris: ["https://a.example.com/cb"], grant_types: ["refresh_token"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_client_metadata" });
  });
});

describe("utilidades criptográficas", () => {
  it("los tokens opacos llevan prefijo y son distintos cada vez", () => {
    const a = generateOpaqueToken("lino_at_");
    const b = generateOpaqueToken("lino_at_");
    expect(a.startsWith("lino_at_")).toBe(true);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(40);
  });

  it("SHA-256 en hexadecimal de longitud fija", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

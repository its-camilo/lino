import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { makeSignature } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreateAccountInput, McpScope } from "@lino/contracts";
import {
  accounts,
  auditLogs,
  createDb,
  type Db,
  mcpPendingWrites,
  oauthAuthorizationCodes,
  oauthClients,
  oauthGrants,
  oauthTokens,
  sessions,
  userSettings,
  users,
  withUserContext,
} from "@lino/db";
import { GET as getAuthorizationServer } from "@/app/api/well-known/oauth-authorization-server/route";
import { GET as getProtectedResource } from "@/app/api/well-known/oauth-protected-resource/route";
import { POST as postRegister } from "@/app/api/oauth/register/route";
import { GET as listGrants } from "@/app/api/oauth-grants/route";
import { DELETE as deleteGrant } from "@/app/api/oauth-grants/[id]/route";
import { createAccount } from "../../accounts";
import { ApiError } from "../../errors";
import { handleMcpPost } from "../../mcp/handler";
import { createMcpToken } from "../../mcp-tokens";
import { getSessionUser } from "../../session";
import { type AuthorizeUser, resolveAuthorizePage, resolveConsentDecision } from "../authorize";
import { ACCESS_TOKEN_PREFIX } from "../config";
import { pkceS256Challenge, sha256Hex } from "../crypto";
import { listOAuthGrants, revokeOAuthGrant } from "../grants";
import { handleRevocationRequest, handleTokenRequest } from "../tokens";

// Base de datos de prueba. Sin DATABASE_URL, la suite se omite.
const DATABASE_URL = process.env.DATABASE_URL;
const ORIGIN = "http://localhost";
const APP_ROLE = "lino_test_app";
const LABEL_CLIENT = "Asistente de prueba";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk-extra_pruebas";
const WRONG_VERIFIER = "otro-verificador-que-no-coincide-con-el-challenge-123";
const REDIRECT = "http://localhost:33418/callback";

// Auth de Better Auth para leer la sesión firmada. Valores solo de prueba, no son credenciales reales.
const AUTH_SECRET = "secreto-de-prueba-solo-para-vitest-0123456789";
process.env.BETTER_AUTH_SECRET = AUTH_SECRET;
process.env.BETTER_AUTH_URL = ORIGIN;
process.env.GOOGLE_CLIENT_ID = "prueba-client-id.test";
process.env.GOOGLE_CLIENT_SECRET = "prueba-client-secret";

type Json = Record<string, unknown>;

describe.skipIf(!DATABASE_URL)("OAuth 2.1 del MCP de Lino contra Postgres", () => {
  // Administrador: siembra datos y verifica filas sin RLS.
  let admin: Db;
  // Rol de la aplicación, sin BYPASSRLS: RLS sí aplica a los flujos OAuth.
  let app: Db;
  const userIds: string[] = [];
  const clientIds: string[] = [];

  beforeAll(async () => {
    admin = createDb(DATABASE_URL);
    app = createDb(DATABASE_URL, { options: `-c role=${APP_ROLE}` });
    try {
      await admin.execute(sql`CREATE ROLE ${sql.raw(APP_ROLE)} NOLOGIN`);
    } catch {
      // Ya existe (otra suite lo creó). No pasa nada.
    }
    await admin.execute(sql`GRANT USAGE ON SCHEMA public TO ${sql.raw(APP_ROLE)}`);
    await admin.execute(sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${sql.raw(APP_ROLE)}`);
  });

  afterAll(async () => {
    if (userIds.length > 0) await admin.delete(users).where(inArray(users.id, userIds));
    if (clientIds.length > 0) await admin.delete(oauthClients).where(inArray(oauthClients.clientId, clientIds));
  });

  // Usuario sintético. aiConfirmWrites decide si las escrituras MCP quedan pendientes.
  async function newUser(aiConfirmWrites = false): Promise<AuthorizeUser> {
    const id = randomUUID();
    const user = { id, name: "Persona de prueba", email: `${id}@example.test` };
    await admin.insert(users).values(user);
    await admin.insert(userSettings).values({ userId: id, displayName: "Prueba", aiConfirmWrites });
    userIds.push(id);
    return user;
  }

  // Cookie de sesión firmada como Better Auth (mismo HMAC que su helper de pruebas). Inserta la fila en sessions.
  async function sessionCookie(userId: string): Promise<string> {
    const token = randomBytes(24).toString("base64url");
    await admin.insert(sessions).values({
      id: randomUUID(),
      token,
      userId,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    const signature = await makeSignature(token, AUTH_SECRET);
    return `better-auth.session_token=${token}.${signature}`;
  }

  async function registerClient(body: Json): Promise<Json & { status: number }> {
    const res = await postRegister(
      new Request(`${ORIGIN}/api/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const json = (await res.json()) as Json;
    if (typeof json["client_id"] === "string") clientIds.push(json["client_id"]);
    return { ...json, status: res.status };
  }

  function formRequest(path: string, fields: Record<string, string>): Request {
    return new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  }

  async function tokenCall(fields: Record<string, string>, headers: Record<string, string> = {}) {
    const request = new Request(`${ORIGIN}/api/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
    });
    const res = await handleTokenRequest(app, request);
    return { status: res.status, body: (await res.json()) as Json, headers: res.headers };
  }

  function authorizeQuery(clientId: string, extra: Record<string, string> = {}): URLSearchParams {
    return new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: pkceS256Challenge(VERIFIER),
      code_challenge_method: "S256",
      state: "estado-123",
      ...extra,
    });
  }

  // Envía la decisión del consentimiento. allow = "deny" para cancelar.
  async function decide(query: URLSearchParams, user: AuthorizeUser, allow: McpScope[] | "deny", originHeader = ORIGIN) {
    const form = new URLSearchParams(query);
    if (allow === "deny") {
      form.set("decision", "deny");
    } else {
      form.set("decision", "allow");
      for (const scope of allow) form.append("allow_scope", scope);
    }
    return resolveConsentDecision(app, { form, origin: ORIGIN, originHeader, user });
  }

  function codeFrom(location: string): string {
    const code = new URL(location).searchParams.get("code");
    if (!code) throw new Error(`La redirección no trae código: ${location}`);
    return code;
  }

  // Registra un cliente público y autoriza a un usuario. Devuelve los tokens emitidos.
  async function connect(user: AuthorizeUser, scopes: McpScope[]) {
    const registered = await registerClient({ client_name: LABEL_CLIENT, redirect_uris: [REDIRECT] });
    const clientId = String(registered["client_id"]);
    const location = await decide(authorizeQuery(clientId), user, scopes);
    const exchange = await tokenCall({
      grant_type: "authorization_code",
      code: codeFrom(location),
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: VERIFIER,
    });
    if (exchange.status !== 200) throw new Error(`El canje falló: ${JSON.stringify(exchange.body)}`);
    return {
      clientId,
      access: String(exchange.body["access_token"]),
      refresh: String(exchange.body["refresh_token"]),
    };
  }

  async function grantOf(userId: string, clientId: string) {
    const [grant] = await admin
      .select()
      .from(oauthGrants)
      .where(and(eq(oauthGrants.userId, userId), eq(oauthGrants.clientId, clientId)));
    if (!grant) throw new Error("No hay grant para este usuario y cliente");
    return grant;
  }

  async function mcpCall(token: string, body: unknown) {
    const response = await handleMcpPost(
      new Request(`${ORIGIN}/api/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      }),
      { db: app, env: {} },
    );
    return { status: response.status, headers: response.headers, body: (await response.json()) as Json };
  }

  async function callTool(token: string, name: string, args: Json) {
    const reply = await mcpCall(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const result = reply.body["result"] as { isError?: boolean; content: Array<{ text: string }> } | undefined;
    return { status: reply.status, headers: reply.headers, isError: result?.isError === true, text: result?.content[0]?.text ?? "" };
  }

  async function listTools(token: string): Promise<number> {
    return (await mcpCall(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status;
  }

  // ---------- Descubrimiento y registro ----------

  describe("descubrimiento y registro dinámico", () => {
    it("el recurso protegido apunta al MCP del origen de la petición (preview incluido)", async () => {
      const res = await getProtectedResource(
        new Request(`${ORIGIN}/api/well-known/oauth-protected-resource`, {
          headers: { "x-forwarded-host": "lino-preview.example.test", "x-forwarded-proto": "https" },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toEqual({
        resource: "https://lino-preview.example.test/api/mcp",
        authorization_servers: ["https://lino-preview.example.test"],
        scopes_supported: ["lino:read", "lino:write"],
        bearer_methods_supported: ["header"],
      });
    });

    it("la metadata del servidor de autorización trae endpoints absolutos y CORS", async () => {
      const res = await getAuthorizationServer(new Request(`${ORIGIN}/api/well-known/oauth-authorization-server`));
      const meta = (await res.json()) as Json;
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(meta["issuer"]).toBe(ORIGIN);
      expect(meta["authorization_endpoint"]).toBe(`${ORIGIN}/oauth/authorize`);
      expect(meta["token_endpoint"]).toBe(`${ORIGIN}/api/oauth/token`);
      expect(meta["registration_endpoint"]).toBe(`${ORIGIN}/api/oauth/register`);
      expect(meta["revocation_endpoint"]).toBe(`${ORIGIN}/api/oauth/revoke`);
      expect(meta["code_challenge_methods_supported"]).toEqual(["S256"]);
    });

    it("un cliente público se registra con 201, sin secreto y con nombre por defecto", async () => {
      const body = await registerClient({ redirect_uris: [REDIRECT] });
      expect(body["status"]).toBe(201);
      expect(body["client_name"]).toBe("Cliente MCP");
      expect(body["token_endpoint_auth_method"]).toBe("none");
      expect(body["client_secret"]).toBeUndefined();
      expect(body["response_types"]).toEqual(["code"]);
    });

    it("un cliente confidencial recibe el secreto una vez y en la base solo queda su hash", async () => {
      const body = await registerClient({
        client_name: "Confidencial",
        redirect_uris: ["https://confidencial.example.test/cb"],
        token_endpoint_auth_method: "client_secret_post",
      });
      const secret = String(body["client_secret"]);
      expect(secret.length).toBeGreaterThan(20);

      const [row] = await admin.select().from(oauthClients).where(eq(oauthClients.clientId, String(body["client_id"])));
      expect(row?.clientSecretHash).toBe(sha256Hex(secret));
      expect(row?.clientSecretHash).not.toBe(secret);
    });
  });

  // ---------- Autorización (página y decisión) ----------

  describe("autorización", () => {
    it("sin sesión, GET /oauth/authorize redirige a login con next que vuelve a la misma autorización", async () => {
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const query = authorizeQuery(String(registered["client_id"]), { scope: "lino:read" });

      const page = await resolveAuthorizePage(app, { query, origin: ORIGIN, user: null });
      expect(page.kind).toBe("redirect");
      if (page.kind !== "redirect") return;
      expect(page.location.startsWith("/login?next=")).toBe(true);
      const next = new URL(page.location, ORIGIN).searchParams.get("next");
      expect(next).toBe(`/oauth/authorize?${query.toString()}`);
    });

    it("con sesión muestra el consentimiento con los permisos pedidos premarcados", async () => {
      const user = await newUser();
      const registered = await registerClient({ client_name: "Lectura", redirect_uris: [REDIRECT] });
      const page = await resolveAuthorizePage(app, {
        query: authorizeQuery(String(registered["client_id"]), { scope: "lino:read" }),
        origin: ORIGIN,
        user,
      });
      expect(page.kind).toBe("consent");
      if (page.kind !== "consent") return;
      expect(page.view.clientName).toBe("Lectura");
      expect(page.view.requested).toEqual(["lino:read"]);
      expect(page.view.user.email).toBe(user.email);
    });

    it("sin scope pide lectura y escritura", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const page = await resolveAuthorizePage(app, {
        query: authorizeQuery(String(registered["client_id"])),
        origin: ORIGIN,
        user,
      });
      expect(page.kind === "consent" && page.view.requested).toEqual(["lino:read", "lino:write"]);
    });

    it("sin PKCE, el error vuelve al redirect_uri con state e iss, sin código", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const query = authorizeQuery(String(registered["client_id"]));
      query.delete("code_challenge");

      const page = await resolveAuthorizePage(app, { query, origin: ORIGIN, user });
      expect(page.kind).toBe("redirect");
      if (page.kind !== "redirect") return;
      const target = new URL(page.location);
      expect(target.origin + target.pathname).toBe(REDIRECT);
      expect(target.searchParams.get("error")).toBe("invalid_request");
      expect(target.searchParams.get("state")).toBe("estado-123");
      expect(target.searchParams.get("iss")).toBe(ORIGIN);
      expect(target.searchParams.get("code")).toBeNull();
    });

    it("code_challenge_method=plain se rechaza", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const query = authorizeQuery(String(registered["client_id"]), { code_challenge_method: "plain" });
      const page = await resolveAuthorizePage(app, { query, origin: ORIGIN, user });
      expect(page.kind === "redirect" && new URL(page.location).searchParams.get("error")).toBe("invalid_request");
    });

    it("un redirect_uri no registrado muestra error de Lino y no redirige", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const query = authorizeQuery(String(registered["client_id"]), { redirect_uri: "http://localhost:9999/otro" });
      const page = await resolveAuthorizePage(app, { query, origin: ORIGIN, user });
      expect(page.kind).toBe("error");
    });

    it("un cliente desconocido muestra error de Lino y no redirige", async () => {
      const user = await newUser();
      const page = await resolveAuthorizePage(app, {
        query: authorizeQuery("cliente-que-no-existe"),
        origin: ORIGIN,
        user,
      });
      expect(page.kind).toBe("error");
    });

    it("un resource que no es el MCP de este origen da invalid_target", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const query = authorizeQuery(String(registered["client_id"]), { resource: "https://otro.example.test/api/mcp" });
      const page = await resolveAuthorizePage(app, { query, origin: ORIGIN, user });
      expect(page.kind === "redirect" && new URL(page.location).searchParams.get("error")).toBe("invalid_target");
    });

    it("cancelar redirige con access_denied y no crea código", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      const location = await decide(authorizeQuery(clientId), user, "deny");
      expect(new URL(location).searchParams.get("error")).toBe("access_denied");
      expect(new URL(location).searchParams.get("state")).toBe("estado-123");

      const codes = await admin.select().from(oauthAuthorizationCodes).where(eq(oauthAuthorizationCodes.userId, user.id));
      expect(codes).toHaveLength(0);
    });

    it("un envío con Origin de otro sitio no concede nada y vuelve a la autorización", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      const location = await decide(authorizeQuery(clientId), user, ["lino:read"], "https://atacante.example.test");
      expect(location.startsWith("/oauth/authorize?")).toBe(true);

      const codes = await admin.select().from(oauthAuthorizationCodes).where(eq(oauthAuthorizationCodes.userId, user.id));
      expect(codes).toHaveLength(0);
    });

    it("permitir crea el grant y un código que solo queda guardado como hash", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      const location = await decide(authorizeQuery(clientId), user, ["lino:read", "lino:write"]);
      const code = codeFrom(location);
      expect(new URL(location).searchParams.get("state")).toBe("estado-123");

      const [row] = await admin.select().from(oauthAuthorizationCodes).where(eq(oauthAuthorizationCodes.userId, user.id));
      expect(row?.codeHash).toBe(sha256Hex(code));
      expect(row?.codeHash).not.toBe(code);
      expect(row?.usedAt).toBeNull();
      const grant = await grantOf(user.id, clientId);
      expect(grant.scopes).toEqual(["lino:read", "lino:write"]);
    });

    it("el consentimiento nunca amplía lo que pidió el cliente", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      await decide(authorizeQuery(clientId, { scope: "lino:read" }), user, ["lino:read", "lino:write"]);
      const grant = await grantOf(user.id, clientId);
      expect(grant.scopes).toEqual(["lino:read"]);
    });
  });

  // ---------- Tokens ----------

  describe("token endpoint", () => {
    it("código y PKCE correctos emiten access y refresh opacos, sin caché", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      const location = await decide(authorizeQuery(clientId), user, ["lino:read", "lino:write"]);

      const res = await tokenCall({
        grant_type: "authorization_code",
        code: codeFrom(location),
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: VERIFIER,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "lino:read lino:write" });
      expect(String(res.body["access_token"]).startsWith(ACCESS_TOKEN_PREFIX)).toBe(true);
      expect(String(res.body["refresh_token"]).startsWith("lino_rt_")).toBe(true);

      const [row] = await admin
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.accessTokenHash, sha256Hex(String(res.body["access_token"]))));
      expect(row).toBeDefined();
      expect(row?.authorizationCodeHash).toBe(sha256Hex(codeFrom(location)));
    });

    it("PKCE incorrecto falla y el código queda quemado", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      const code = codeFrom(await decide(authorizeQuery(clientId), user, ["lino:read"]));

      const wrong = await tokenCall({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: WRONG_VERIFIER,
      });
      expect(wrong.status).toBe(400);
      expect(wrong.body).toMatchObject({ error: "invalid_grant" });

      const right = await tokenCall({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: VERIFIER,
      });
      expect(right.body).toMatchObject({ error: "invalid_grant" });
    });

    it("reusar un código falla y revoca el access que ya se emitió con él", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT] });
      const clientId = String(registered["client_id"]);
      const code = codeFrom(await decide(authorizeQuery(clientId), user, ["lino:read"]));
      const exchange = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: VERIFIER };

      const first = await tokenCall(exchange);
      expect(first.status).toBe(200);
      const second = await tokenCall(exchange);
      expect(second.status).toBe(400);
      expect(second.body).toMatchObject({ error: "invalid_grant" });

      expect(await listTools(String(first.body["access_token"]))).toBe(401);
    });

    it("un redirect_uri distinto al de la autorización falla", async () => {
      const user = await newUser();
      const registered = await registerClient({ redirect_uris: [REDIRECT, "http://localhost:44444/otro"] });
      const clientId = String(registered["client_id"]);
      const code = codeFrom(await decide(authorizeQuery(clientId), user, ["lino:read"]));

      const res = await tokenCall({
        grant_type: "authorization_code",
        code,
        redirect_uri: "http://localhost:44444/otro",
        client_id: clientId,
        code_verifier: VERIFIER,
      });
      expect(res.body).toMatchObject({ error: "invalid_grant" });
    });

    it("un cliente confidencial con secreto incorrecto responde invalid_client con 401", async () => {
      const registered = await registerClient({
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "client_secret_basic",
      });
      const clientId = String(registered["client_id"]);
      const res = await tokenCall(
        { grant_type: "authorization_code", code: "x", redirect_uri: REDIRECT, client_id: clientId, code_verifier: VERIFIER },
        { authorization: `Basic ${Buffer.from(`${clientId}:secreto-equivocado`).toString("base64")}` },
      );
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ error: "invalid_client" });
    });

    it("un cliente confidencial con su secreto canjea el código", async () => {
      const user = await newUser();
      const registered = await registerClient({
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "client_secret_basic",
      });
      const clientId = String(registered["client_id"]);
      const secret = String(registered["client_secret"]);
      const code = codeFrom(await decide(authorizeQuery(clientId), user, ["lino:read"]));

      const res = await tokenCall(
        { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER },
        { authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}` },
      );
      expect(res.status).toBe(200);
    });

    it("un grant_type no soportado responde unsupported_grant_type", async () => {
      const res = await tokenCall({ grant_type: "password", username: "x", password: "y" });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: "unsupported_grant_type" });
    });
  });

  // ---------- Refresh ----------

  describe("refresh con rotación", () => {
    it("rotar emite un par nuevo e invalida el anterior, también su access", async () => {
      const user = await newUser();
      const { clientId, access, refresh } = await connect(user, ["lino:read"]);

      const rotated = await tokenCall({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(rotated.status).toBe(200);
      expect(rotated.body["refresh_token"]).not.toBe(refresh);

      expect(await listTools(access)).toBe(401);
      expect(await listTools(String(rotated.body["access_token"]))).toBe(200);

      const replay = await tokenCall({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(replay.body).toMatchObject({ error: "invalid_grant" });
    });

    it("reusar un refresh ya rotado revoca el grant completo", async () => {
      const user = await newUser();
      const { clientId, refresh } = await connect(user, ["lino:read"]);
      const rotated = await tokenCall({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      const newAccess = String(rotated.body["access_token"]);
      const newRefresh = String(rotated.body["refresh_token"]);

      await tokenCall({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });

      expect(await listTools(newAccess)).toBe(401);
      const latest = await tokenCall({ grant_type: "refresh_token", refresh_token: newRefresh, client_id: clientId });
      expect(latest.body).toMatchObject({ error: "invalid_grant" });
      expect((await grantOf(user.id, clientId)).revokedAt).not.toBeNull();
    });

    it("un scope mayor que el autorizado falla y no gasta el refresh", async () => {
      const user = await newUser();
      const { clientId, refresh } = await connect(user, ["lino:read"]);

      const widened = await tokenCall({
        grant_type: "refresh_token",
        refresh_token: refresh,
        client_id: clientId,
        scope: "lino:read lino:write",
      });
      expect(widened.status).toBe(400);
      expect(widened.body).toMatchObject({ error: "invalid_scope" });

      const retry = await tokenCall({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(retry.status).toBe(200);
      expect(retry.body["scope"]).toBe("lino:read");
    });
  });

  // ---------- /api/mcp con OAuth ----------

  describe("/api/mcp con token OAuth", () => {
    it("un token de lectura lista herramientas y lee cuentas", async () => {
      const user = await newUser();
      const { access } = await connect(user, ["lino:read"]);
      await withUserContext(app, user.id, (tx) =>
        createAccount(tx, user.id, {
          name: "Caja OAuth",
          kind: "cash",
          currency: "COP",
          ownBalance: "250",
          idempotencyKey: `seed-${randomUUID()}`,
        } satisfies CreateAccountInput),
      );

      expect(await listTools(access)).toBe(200);
      const read = await callTool(access, "list_accounts", {});
      expect(read.isError).toBe(false);
      expect(read.text).toContain("Caja OAuth");
    });

    it("un token de solo lectura recibe 403 con insufficient_scope al escribir", async () => {
      const user = await newUser();
      const { access } = await connect(user, ["lino:read"]);
      const reply = await mcpCall(access, {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: {
          name: "update_manual_balance",
          arguments: { accountId: randomUUID(), ownBalance: "1", idempotencyKey: `ro-${randomUUID()}` },
        },
      });
      expect(reply.status).toBe(403);
      expect(reply.headers.get("www-authenticate")).toBe('Bearer error="insufficient_scope", scope="lino:write"');
    });

    it("una escritura con confirmación queda pendiente sin token personal y con el nombre del cliente", async () => {
      const user = await newUser(true);
      const accountId = await withUserContext(app, user.id, async (tx) => {
        const created = await createAccount(tx, user.id, {
          name: "Cuenta a confirmar",
          kind: "cash",
          currency: "COP",
          ownBalance: "100",
          idempotencyKey: `seed-${randomUUID()}`,
        } satisfies CreateAccountInput);
        return created.result.id;
      });
      const { access } = await connect(user, ["lino:read", "lino:write"]);

      const proposed = await callTool(access, "update_manual_balance", {
        accountId,
        ownBalance: "999",
        idempotencyKey: `pend-${randomUUID()}`,
      });
      expect(proposed.isError).toBe(false);
      expect(proposed.text).toContain("pending_confirmation");

      const [pending] = await admin.select().from(mcpPendingWrites).where(eq(mcpPendingWrites.userId, user.id));
      expect(pending?.tokenId).toBeNull();
      expect(pending?.actorLabel).toBe(LABEL_CLIENT);
    });

    it("una escritura sin confirmación queda en la bitácora con el nombre del cliente", async () => {
      const user = await newUser(false);
      const accountId = await withUserContext(app, user.id, async (tx) => {
        const created = await createAccount(tx, user.id, {
          name: "Cuenta directa",
          kind: "cash",
          currency: "COP",
          ownBalance: "100",
          idempotencyKey: `seed-${randomUUID()}`,
        } satisfies CreateAccountInput);
        return created.result.id;
      });
      const { access } = await connect(user, ["lino:read", "lino:write"]);

      const applied = await callTool(access, "update_manual_balance", {
        accountId,
        ownBalance: "300",
        idempotencyKey: `dir-${randomUUID()}`,
      });
      expect(applied.isError).toBe(false);

      const [entry] = await admin
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.userId, user.id), eq(auditLogs.actorType, "mcp_client")));
      expect(entry).toMatchObject({ actorType: "mcp_client", actorLabel: LABEL_CLIENT, toolName: "accounts.update_balance" });
    });

    it("un token personal lino_ sigue funcionando junto al OAuth", async () => {
      const user = await newUser();
      const { token } = await withUserContext(app, user.id, (tx) =>
        createMcpToken(tx, user.id, { label: "Personal", scopes: ["lino:read"] }),
      );
      expect(await listTools(token)).toBe(200);
      await connect(user, ["lino:read"]);
      expect(await listTools(token)).toBe(200);
    });
  });

  // ---------- Revocación y expiración ----------

  describe("revocación y expiración", () => {
    it("RFC 7009: revocar el access lo invalida; revocar un token desconocido responde 200", async () => {
      const user = await newUser();
      const { access } = await connect(user, ["lino:read"]);
      expect(await listTools(access)).toBe(200);

      const revoked = await handleRevocationRequest(
        app,
        formRequest("/api/oauth/revoke", { token: access, token_type_hint: "access_token" }),
      );
      expect(revoked.status).toBe(200);
      expect(await listTools(access)).toBe(401);

      const unknown = await handleRevocationRequest(app, formRequest("/api/oauth/revoke", { token: "no-existe" }));
      expect(unknown.status).toBe(200);
    });

    it("revocar el grant desde Perfil deja en 401 todos sus tokens", async () => {
      const user = await newUser();
      const { clientId, access } = await connect(user, ["lino:read"]);
      const grant = await grantOf(user.id, clientId);

      const revoked = await withUserContext(app, user.id, (tx) => revokeOAuthGrant(tx, user.id, grant.id));
      expect(revoked.revokedAt).not.toBeNull();
      expect(await listTools(access)).toBe(401);
    });

    it("un access vencido responde 401", async () => {
      const user = await newUser();
      const { access } = await connect(user, ["lino:read"]);
      await admin
        .update(oauthTokens)
        .set({ accessExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(oauthTokens.accessTokenHash, sha256Hex(access)));
      expect(await listTools(access)).toBe(401);
    });
  });

  // ---------- Aislamiento y Perfil ----------

  describe("aislamiento entre usuarios y Perfil", () => {
    it("un usuario no ve ni revoca los grants de otro", async () => {
      const owner = await newUser();
      const intruder = await newUser();
      const { clientId, access } = await connect(owner, ["lino:read"]);
      const grant = await grantOf(owner.id, clientId);

      const visible = await withUserContext(app, intruder.id, (tx) => listOAuthGrants(tx, intruder.id));
      expect(visible).toEqual([]);

      await expect(withUserContext(app, intruder.id, (tx) => revokeOAuthGrant(tx, intruder.id, grant.id))).rejects.toThrow(
        ApiError,
      );
      expect((await grantOf(owner.id, clientId)).revokedAt).toBeNull();
      expect(await listTools(access)).toBe(200);
    });

    it("la sesión firmada de Better Auth identifica al usuario", async () => {
      const user = await newUser();
      const cookie = await sessionCookie(user.id);
      const sessionUser = await getSessionUser(new Headers({ cookie }));
      expect(sessionUser?.id).toBe(user.id);
    });

    it("GET /api/oauth-grants exige sesión y lista solo los grants propios", async () => {
      const user = await newUser();
      await connect(user, ["lino:read"]);

      const anonymous = await listGrants(new Request(`${ORIGIN}/api/oauth-grants`));
      expect(anonymous.status).toBe(401);

      const cookie = await sessionCookie(user.id);
      const res = await listGrants(new Request(`${ORIGIN}/api/oauth-grants`, { headers: { cookie } }));
      expect(res.status).toBe(200);
      const list = (await res.json()) as Array<{ clientName: string; scopes: string[]; revokedAt: string | null }>;
      expect(list.map((g) => g.clientName)).toContain(LABEL_CLIENT);
      expect(list.every((g) => g.revokedAt === null)).toBe(true);
    });

    it("DELETE /api/oauth-grants/[id] revoca el propio grant y da 404 con el de otro", async () => {
      const owner = await newUser();
      const other = await newUser();
      const { clientId, access } = await connect(owner, ["lino:read"]);
      const grant = await grantOf(owner.id, clientId);

      const otherCookie = await sessionCookie(other.id);
      const denied = await deleteGrant(
        new Request(`${ORIGIN}/api/oauth-grants/${grant.id}`, { method: "DELETE", headers: { cookie: otherCookie } }),
        { params: Promise.resolve({ id: grant.id }) },
      );
      expect(denied.status).toBe(404);

      const ownerCookie = await sessionCookie(owner.id);
      const ok = await deleteGrant(
        new Request(`${ORIGIN}/api/oauth-grants/${grant.id}`, { method: "DELETE", headers: { cookie: ownerCookie } }),
        { params: Promise.resolve({ id: grant.id }) },
      );
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { revokedAt: string | null }).revokedAt).not.toBeNull();
      expect(await listTools(access)).toBe(401);
    });

    it("la tabla de cuentas sigue aislada por RLS para el rol de la app", async () => {
      const user = await newUser();
      const other = await newUser();
      await withUserContext(app, user.id, (tx) =>
        createAccount(tx, user.id, {
          name: "Privada",
          kind: "cash",
          currency: "COP",
          ownBalance: "1",
          idempotencyKey: `seed-${randomUUID()}`,
        } satisfies CreateAccountInput),
      );
      const seen = await withUserContext(app, other.id, (tx) => tx.select().from(accounts));
      expect(seen).toEqual([]);
    });
  });
});

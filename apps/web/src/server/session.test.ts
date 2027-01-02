import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "./oauth/crypto";

// Estado de prueba: variables de entorno simuladas, filas que devuelve la base y llamadas a Better Auth.
const state = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  rows: [] as Array<{ user_id: string; email: string; name: string; image: string | null }>,
  executed: [] as unknown[],
  getSession: vi.fn(),
}));

vi.mock("./env", () => ({
  env: (name: string) => state.env[name],
  isAuthConfigured: () => true,
}));

vi.mock("./auth", () => ({
  getAuth: () => ({ api: { getSession: state.getSession } }),
}));

vi.mock("@lino/db", () => ({
  getDb: () => ({
    execute: async (query: unknown) => {
      state.executed.push(query);
      return { rows: state.rows };
    },
  }),
}));

import { getSessionUser, parseAuthorizationCredential } from "./session";

const IOS_TOKEN = "lino_at_token-ios-de-prueba";

function headers(authorization?: string): Headers {
  const h = new Headers();
  if (authorization !== undefined) h.set("authorization", authorization);
  return h;
}

beforeEach(() => {
  state.env = { AUTH_ALLOWED_EMAILS: "" };
  state.rows = [];
  state.executed = [];
  state.getSession.mockReset();
  state.getSession.mockResolvedValue(null);
});

describe("parseAuthorizationCredential", () => {
  it("extrae un Bearer lino_at_ sin importar mayúsculas del esquema", () => {
    expect(parseAuthorizationCredential(`Bearer ${IOS_TOKEN}`)).toEqual({ kind: "access", token: IOS_TOKEN });
    expect(parseAuthorizationCredential(`bearer ${IOS_TOKEN}`)).toEqual({ kind: "access", token: IOS_TOKEN });
  });

  it("no trata como OAuth de iOS otros prefijos, como los tokens personales lino_", () => {
    expect(parseAuthorizationCredential("Bearer lino_mcp_abcdef")).toEqual({ kind: "invalid" });
    expect(parseAuthorizationCredential("Bearer lino_rt_abcdef")).toEqual({ kind: "invalid" });
  });

  it("rechaza esquemas inválidos y Bearer sin token como inválidos", () => {
    expect(parseAuthorizationCredential("Basic dXNlcjpwYXNz")).toEqual({ kind: "none" });
    expect(parseAuthorizationCredential("Bearer")).toEqual({ kind: "invalid" });
    expect(parseAuthorizationCredential("Bearer ")).toEqual({ kind: "invalid" });
    expect(parseAuthorizationCredential("Bearer a b")).toEqual({ kind: "invalid" });
    expect(parseAuthorizationCredential("Bearerlino_at_x")).toEqual({ kind: "none" });
  });

  it("sin encabezado devuelve none", () => {
    expect(parseAuthorizationCredential(null)).toEqual({ kind: "none" });
  });
});

describe("getSessionUser con Bearer de la app iOS", () => {
  it("devuelve el SessionUser cuando el token es válido y el correo está permitido", async () => {
    state.rows = [{ user_id: "u1", email: "ana@example.com", name: "Ana", image: null }];

    const user = await getSessionUser(headers(`Bearer ${IOS_TOKEN}`));

    expect(user).toEqual({ id: "u1", email: "ana@example.com", name: "Ana", image: null });
    expect(state.getSession).not.toHaveBeenCalled();
  });

  it("envía el hash del token a la función, nunca el token en claro", async () => {
    state.rows = [{ user_id: "u1", email: "ana@example.com", name: "Ana", image: "https://img" }];

    await getSessionUser(headers(`Bearer ${IOS_TOKEN}`));

    const serialized = JSON.stringify(state.executed[0]);
    expect(serialized).toContain(sha256Hex(IOS_TOKEN));
    expect(serialized).not.toContain(IOS_TOKEN);
  });

  it("devuelve null si el correo no está en AUTH_ALLOWED_EMAILS", async () => {
    state.env = { AUTH_ALLOWED_EMAILS: "otra@example.com" };
    state.rows = [{ user_id: "u1", email: "ana@example.com", name: "Ana", image: null }];

    expect(await getSessionUser(headers(`Bearer ${IOS_TOKEN}`))).toBeNull();
    expect(state.getSession).not.toHaveBeenCalled();
  });

  it("acepta el correo permitido ignorando mayúsculas", async () => {
    state.env = { AUTH_ALLOWED_EMAILS: "Ana@Example.com" };
    state.rows = [{ user_id: "u1", email: "ana@example.com", name: "Ana", image: null }];

    expect(await getSessionUser(headers(`Bearer ${IOS_TOKEN}`))).not.toBeNull();
  });

  it("devuelve null si el token no existe o no es válido, y no prueba la cookie", async () => {
    state.rows = [];

    expect(await getSessionUser(headers(`Bearer ${IOS_TOKEN}`))).toBeNull();
    expect(state.getSession).not.toHaveBeenCalled();
  });

  it("devuelve null con un Bearer de otro prefijo y no prueba la cookie", async () => {
    expect(await getSessionUser(headers("Bearer lino_mcp_abcdef"))).toBeNull();
    expect(state.executed).toHaveLength(0);
    expect(state.getSession).not.toHaveBeenCalled();
  });
});

describe("getSessionUser sin Bearer", () => {
  it("usa la sesión de Better Auth (cookie)", async () => {
    state.getSession.mockResolvedValue({
      user: { id: "u2", email: "luis@example.com", name: "Luis", image: undefined },
    });

    const user = await getSessionUser(headers());

    expect(user).toEqual({ id: "u2", email: "luis@example.com", name: "Luis", image: null });
    expect(state.executed).toHaveLength(0);
  });

  it("devuelve null si no hay sesión", async () => {
    expect(await getSessionUser(headers())).toBeNull();
  });
});

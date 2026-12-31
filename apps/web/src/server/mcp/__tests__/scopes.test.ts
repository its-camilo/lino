import { describe, expect, it } from "vitest";
import { hasScope, normalizeScopes } from "../scopes";
import { readBearerToken } from "../bearer";

describe("scopes de MCP", () => {
  it("lino:write incluye lectura al normalizar", () => {
    expect(normalizeScopes(["lino:write"])).toEqual(["lino:read", "lino:write"]);
  });

  it("normalizar no repite scopes ni cambia el orden", () => {
    expect(normalizeScopes(["lino:write", "lino:read", "lino:read"])).toEqual(["lino:read", "lino:write"]);
    expect(normalizeScopes(["lino:read"])).toEqual(["lino:read"]);
  });

  it("un token de solo lectura no puede escribir", () => {
    expect(hasScope(["lino:read"], "lino:read")).toBe(true);
    expect(hasScope(["lino:read"], "lino:write")).toBe(false);
  });

  it("un token con escritura también puede leer aunque no lo tenga explícito", () => {
    expect(hasScope(["lino:write"], "lino:read")).toBe(true);
    expect(hasScope(["lino:write"], "lino:write")).toBe(true);
  });
});

describe("lectura del encabezado Bearer", () => {
  it("extrae el token", () => {
    expect(readBearerToken("Bearer lino_abc")).toBe("lino_abc");
    expect(readBearerToken("bearer   lino_abc")).toBe("lino_abc");
  });

  it("rechaza encabezados ausentes o mal formados", () => {
    expect(readBearerToken(null)).toBeNull();
    expect(readBearerToken("")).toBeNull();
    expect(readBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(readBearerToken("Bearer")).toBeNull();
    expect(readBearerToken("Bearer a b")).toBeNull();
  });
});

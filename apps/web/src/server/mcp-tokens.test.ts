import { describe, expect, it } from "vitest";
import { generateMcpToken, hashMcpToken, mcpTokenPrefix } from "./mcp-tokens";

describe("tokens MCP", () => {
  it("genera lino_ seguido de 24 bytes en base64url", () => {
    const token = generateMcpToken();
    expect(token).toMatch(/^lino_[A-Za-z0-9_-]{32}$/);
  });

  it("cada token es distinto", () => {
    expect(generateMcpToken()).not.toBe(generateMcpToken());
  });

  it("el prefijo son los primeros 12 caracteres", () => {
    expect(mcpTokenPrefix("lino_abcdefghijklmnop")).toBe("lino_abcdefg");
  });

  it("el hash es SHA-256 en hexadecimal, estable y distinto del token", () => {
    const token = "lino_test-token-value";
    const hash = hashMcpToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashMcpToken(token));
    expect(hash).not.toContain(token);
    // Vector conocido: SHA-256 de la cadena "abc".
    expect(hashMcpToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

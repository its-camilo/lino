import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptJson, encryptJson, loadMasterKey } from "./crypto-box";

const KEY = randomBytes(32);
const parseSecret = (raw: unknown) => raw as { apiKey: string; apiSecret: string };
const SECRET = { apiKey: "clave-de-prueba-0001", apiSecret: "secreto-de-prueba-0001" };

describe("cifrado de credenciales (AES-256-GCM)", () => {
  it("cifra y descifra el mismo JSON", () => {
    const box = encryptJson(SECRET, "user-1:binance", KEY);
    expect(decryptJson(box, "user-1:binance", parseSecret, KEY)).toEqual(SECRET);
  });

  it("el texto cifrado no contiene el valor en claro", () => {
    const box = encryptJson(SECRET, "user-1:binance", KEY);
    expect(box.ciphertext).not.toContain("secreto");
    expect(Buffer.from(box.ciphertext, "base64").toString("utf8")).not.toContain(SECRET.apiSecret);
  });

  it("usa un IV distinto en cada cifrado", () => {
    const a = encryptJson(SECRET, "user-1:binance", KEY);
    const b = encryptJson(SECRET, "user-1:binance", KEY);
    expect(a.iv).not.toBe(b.iv);
    expect(Buffer.from(a.iv, "base64")).toHaveLength(12);
  });

  it("no descifra con otro contexto (copiar la fila a otro usuario falla)", () => {
    const box = encryptJson(SECRET, "user-1:binance", KEY);
    expect(() => decryptJson(box, "user-2:binance", parseSecret, KEY)).toThrow(/No pudimos descifrar/);
  });

  it("detecta una modificación del texto cifrado", () => {
    const box = encryptJson(SECRET, "user-1:binance", KEY);
    const bytes = Buffer.from(box.ciphertext, "base64");
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    expect(() => decryptJson({ ...box, ciphertext: bytes.toString("base64") }, "user-1:binance", parseSecret, KEY)).toThrow(
      /No pudimos descifrar/,
    );
  });

  it("no descifra con otra clave maestra", () => {
    const box = encryptJson(SECRET, "user-1:binance", KEY);
    expect(() => decryptJson(box, "user-1:binance", parseSecret, randomBytes(32))).toThrow(/No pudimos descifrar/);
  });
});

describe("clave maestra", () => {
  const VALUE_KEY = "ENCRYPTION_MASTER_KEY";
  let previous: string | undefined;

  const setKey = (value: string | undefined) => {
    if (value === undefined) delete process.env[VALUE_KEY];
    else process.env[VALUE_KEY] = value;
  };

  beforeEach(() => {
    previous = process.env[VALUE_KEY];
  });

  afterEach(() => {
    setKey(previous);
  });

  it("acepta 32 bytes en base64 o 64 caracteres hex", () => {
    setKey(randomBytes(32).toString("base64"));
    expect(loadMasterKey()).toHaveLength(32);
    setKey("ab".repeat(32));
    expect(loadMasterKey()).toHaveLength(32);
  });

  it("si falta, el error lo dice sin imprimir ningún valor", () => {
    setKey(undefined);
    expect(() => loadMasterKey()).toThrow(/Falta la variable ENCRYPTION_MASTER_KEY/);
  });

  it("si no mide 32 bytes, el error no muestra el valor recibido", () => {
    const wrong = "valor-corto-de-prueba";
    setKey(wrong);
    let message = "";
    try {
      loadMasterKey();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/32 bytes/);
    expect(message).not.toContain(wrong);
  });
});

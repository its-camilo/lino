import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "./env";

// Cifrado de credenciales con AES-256-GCM. La clave viene de ENCRYPTION_MASTER_KEY
// (32 bytes en base64 o 64 caracteres hex). Los errores nunca imprimen su valor.

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX = /^[0-9a-fA-F]{64}$/;

export interface SealedBox {
  // Texto cifrado en base64.
  ciphertext: string;
  // Vector de inicialización aleatorio de 12 bytes, en base64.
  iv: string;
  // Etiqueta de autenticación de GCM, en base64.
  authTag: string;
}

// Lee la clave maestra. Se usa en cada operación, así que un cambio de entorno se aplica sin reiniciar.
export function loadMasterKey(): Buffer {
  const raw = env("ENCRYPTION_MASTER_KEY");
  if (!raw) throw new Error("Falta la variable ENCRYPTION_MASTER_KEY para cifrar las credenciales");

  const key = HEX.test(raw) ? Buffer.from(raw, "hex") : BASE64.test(raw) ? Buffer.from(raw, "base64") : null;
  if (!key || key.length !== KEY_BYTES) {
    throw new Error("ENCRYPTION_MASTER_KEY debe ser 32 bytes en base64 o 64 caracteres hex");
  }
  return key;
}

// Cifra un valor JSON. `aad` ata el texto cifrado a un contexto (usuario y proveedor):
// si alguien copia la fila a otro usuario, el descifrado falla.
export function encryptJson(value: unknown, aad: string, key: Buffer = loadMasterKey()): SealedBox {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return {
    ciphertext: body.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

// Descifra y valida la forma del JSON con `parse`. Un fallo de autenticación lanza un error genérico.
export function decryptJson<T>(box: SealedBox, aad: string, parse: (raw: unknown) => T, key: Buffer = loadMasterKey()): T {
  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(box.iv, "base64"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(box.authTag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(box.ciphertext, "base64")), decipher.final()]);
    return parse(JSON.parse(plain.toString("utf8")));
  } catch {
    throw new Error("No pudimos descifrar las credenciales guardadas. Vuelve a guardarlas.");
  }
}

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Secreto aleatorio de 32 bytes en base64url. Sirve para códigos y secretos de cliente.
export function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}

// Token opaco con prefijo, por ejemplo lino_at_ o lino_rt_.
export function generateOpaqueToken(prefix = ""): string {
  return `${prefix}${generateSecret()}`;
}

// En la base solo se guarda el SHA-256 en hexadecimal. Basta porque el valor tiene 256 bits de entropía.
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function constantTimeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// RFC 7636: el verificador tiene entre 43 y 128 caracteres no reservados.
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

export function isValidCodeChallenge(value: string): boolean {
  return CODE_CHALLENGE_PATTERN.test(value);
}

// PKCE con S256: challenge = BASE64URL(SHA256(verifier)).
export function pkceS256Challenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url");
}

// Nunca se acepta el método "plain".
export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (!CODE_VERIFIER_PATTERN.test(codeVerifier)) return false;
  return constantTimeEqualText(pkceS256Challenge(codeVerifier), codeChallenge);
}

// Extrae el token de "Authorization: Bearer <token>". Devuelve null si el encabezado no sirve.
export function readBearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1] ?? null;
}

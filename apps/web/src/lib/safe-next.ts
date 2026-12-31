// Ruta de retorno tras iniciar sesión. Solo acepta /oauth/authorize con su query.
// Es una ruta relativa, así que no abre redirecciones a otros sitios.
const NEXT_PATTERN = /^\/oauth\/authorize(\?[\x21-\x5b\x5d-\x7e]*)?$/;
const MAX_LENGTH = 2048;

export function safeNextPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_LENGTH) return null;
  return NEXT_PATTERN.test(value) ? value : null;
}

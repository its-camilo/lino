// Lista de correos permitidos (AUTH_ALLOWED_EMAILS, separados por coma).
// Vacía = cualquier cuenta de Google. La comparación ignora mayúsculas.

export function parseAllowedEmails(raw: string | undefined): ReadonlySet<string> {
  const emails = (raw ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
  return new Set(emails);
}

export function isEmailAllowed(email: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.size === 0) return true;
  return allowed.has(email.trim().toLowerCase());
}

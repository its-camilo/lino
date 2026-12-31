// Validación de redirect_uri para el registro de clientes (RFC 7591) y para la autorización.

export const MAX_REDIRECT_URI_LENGTH = 2048;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Esquemas que nunca sirven como destino de un código de autorización.
const BLOCKED_PROTOCOLS = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "mailto:", "tel:"]);

// Espacios y caracteres de control. Una URI registrada no debe tenerlos.
function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

// Acepta: https; http solo en loopback (localhost, 127.0.0.1, [::1]); y un esquema propio
// para apps nativas, como com.ejemplo.app:/callback. Rechaza fragmentos.
export function isAllowedRedirectUri(value: string): boolean {
  if (value.length === 0 || value.length > MAX_REDIRECT_URI_LENGTH) return false;
  if (hasControlOrSpace(value) || value.includes("#")) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (BLOCKED_PROTOCOLS.has(url.protocol)) return false;

  if (url.protocol === "https:") return url.hostname !== "";
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);

  // Esquema propio: debe tener algo después de "esquema:" y un nombre de esquema válido.
  const hasTarget = value.length > url.protocol.length;
  return hasTarget && /^[a-z][a-z0-9+.-]*:$/.test(url.protocol);
}

// Respuestas HTTP de los endpoints OAuth: CORS para clientes web, sin caché en tokens y errores RFC 6749.

// Los clientes MCP basados en navegador llaman a estos endpoints desde otro origen.
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization",
  "Access-Control-Max-Age": "600",
};

export function preflightResponse(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function oauthJson(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...headers,
    },
  });
}

export function oauthError(
  status: number,
  error: string,
  description: string,
  headers: Record<string, string> = {},
): Response {
  return oauthJson(status, { error, error_description: description }, headers);
}

// Lee el cuerpo como formulario (lo habitual en OAuth) o como JSON. Devuelve null si no sirve.
// Un campo repetido se rechaza: RFC 6749 no permite parámetros duplicados.
export async function readParams(request: Request): Promise<Record<string, string> | null> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();

  if (type === "application/json") {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return null;
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string") params[key] = value;
    }
    return params;
  }

  if (type === "" || type === "application/x-www-form-urlencoded") {
    const form = new URLSearchParams(await request.text());
    const params: Record<string, string> = {};
    for (const key of new Set(form.keys())) {
      if (form.getAll(key).length > 1) return null;
      params[key] = form.get(key) ?? "";
    }
    return params;
  }

  return null;
}

// Cliente HTTP para la API de Lino. Lanza ApiClientError con el mensaje que devuelve el servidor.

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: string[],
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: "same-origin",
  });

  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = (typeof data === "object" && data !== null ? data : {}) as { error?: unknown; issues?: unknown };
    const message = typeof record.error === "string" ? record.error : "Algo salió mal. Intenta de nuevo.";
    const issues = Array.isArray(record.issues) ? record.issues.filter((i): i is string => typeof i === "string") : [];
    throw new ApiClientError(message, response.status, issues);
  }
  return data as T;
}

// Clave de idempotencia para cada escritura. Un reintento del mismo clic no duplica nada.
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function errorText(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.issues.length > 0 ? `${error.message}: ${error.issues.join("; ")}` : error.message;
  }
  return "No pudimos completar la acción. Revisa tu conexión e intenta de nuevo.";
}

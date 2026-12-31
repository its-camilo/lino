// Cliente HTTP para la API de Lino. Lanza ApiClientError con el mensaje que devuelve el servidor.
import type {
  AuditLogDto,
  CreateMcpTokenInput,
  McpTokenDto,
  OAuthGrantDto,
  PendingWriteDto,
  PendingWriteStatus,
} from "@lino/contracts";
import type { ApprovePendingWriteResponse, CreatedMcpTokenDto, RevertAuditResponse } from "./dto";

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

// ---------- MCP de Lino: tokens ----------

export function listMcpTokens(): Promise<McpTokenDto[]> {
  return apiRequest<McpTokenDto[]>("/api/mcp-tokens");
}

export function createMcpToken(input: CreateMcpTokenInput): Promise<CreatedMcpTokenDto> {
  return apiRequest<CreatedMcpTokenDto>("/api/mcp-tokens", { method: "POST", body: input });
}

export function revokeMcpToken(id: string): Promise<McpTokenDto> {
  return apiRequest<McpTokenDto>(`/api/mcp-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ---------- MCP de Lino: aplicaciones OAuth ----------

export function listOAuthGrants(): Promise<OAuthGrantDto[]> {
  return apiRequest<OAuthGrantDto[]>("/api/oauth-grants");
}

export function revokeOAuthGrant(id: string): Promise<OAuthGrantDto> {
  return apiRequest<OAuthGrantDto>(`/api/oauth-grants/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ---------- Propuestas pendientes ----------

// Sin estado devuelve todas. Con "pending" solo las abiertas.
export function listPendingWrites(status?: PendingWriteStatus): Promise<PendingWriteDto[]> {
  const query = status ? `?${new URLSearchParams({ status })}` : "";
  return apiRequest<PendingWriteDto[]>(`/api/pending-writes${query}`);
}

export function approvePendingWrite(id: string): Promise<ApprovePendingWriteResponse> {
  return apiRequest<ApprovePendingWriteResponse>(`/api/pending-writes/${encodeURIComponent(id)}/approve`, {
    method: "POST",
  });
}

export function rejectPendingWrite(id: string): Promise<PendingWriteDto> {
  return apiRequest<PendingWriteDto>(`/api/pending-writes/${encodeURIComponent(id)}/reject`, { method: "POST" });
}

// ---------- Bitácora ----------

export function listAuditLogs(limit?: number): Promise<AuditLogDto[]> {
  const query = limit === undefined ? "" : `?${new URLSearchParams({ limit: String(limit) })}`;
  return apiRequest<AuditLogDto[]>(`/api/audit${query}`);
}

// Revierte de forma atómica una entrada. Un reintento con la misma clave no vuelve a revertir.
export function revertAuditEntry(id: string, idempotencyKey: string): Promise<RevertAuditResponse> {
  return apiRequest<RevertAuditResponse>(`/api/audit/${encodeURIComponent(id)}/revert`, {
    method: "POST",
    body: { idempotencyKey },
  });
}

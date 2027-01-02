// Cliente HTTP para la API de Lino. Lanza ApiClientError con el mensaje que devuelve el servidor.
import type {
  AnswerTaxPendingInput,
  AssistantThreadDetailDto,
  AssistantThreadDto,
  AuditLogDto,
  ClassifyTransactionInput,
  CreateCreditScoreInput,
  CreateMcpTokenInput,
  CreditScoreDto,
  CreditScoreSummaryDto,
  UpdateCreditScoreInput,
  IntegrationAccountDto,
  IntegrationProvider,
  IntegrationStatusDto,
  McpTokenDto,
  OAuthGrantDto,
  PendingWriteDto,
  PendingWriteStatus,
  RentaDraftResponse,
  SaveBinanceInput,
  SaveIbkrInput,
  TaxPendingItem,
  TaxPendingsResponse,
} from "@lino/contracts";
import type {
  ApprovePendingWriteResponse,
  CreatedMcpTokenDto,
  IntegrationDeleteResultDto,
  IntegrationPreviewDto,
  IntegrationSyncResultDto,
  RevertAuditResponse,
} from "./dto";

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
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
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

// ---------- Integraciones de solo lectura (Binance e IBKR) ----------

export function listIntegrations(): Promise<IntegrationStatusDto[]> {
  return apiRequest<IntegrationStatusDto[]>("/api/integrations");
}

// Guarda las credenciales. Lino las verifica antes de cifrarlas.
export function saveIntegration(
  provider: IntegrationProvider,
  body: SaveBinanceInput | SaveIbkrInput,
): Promise<IntegrationStatusDto> {
  return apiRequest<IntegrationStatusDto>(`/api/integrations/${encodeURIComponent(provider)}`, { method: "PUT", body });
}

export function deleteIntegration(provider: IntegrationProvider, idempotencyKey: string): Promise<IntegrationDeleteResultDto> {
  return apiRequest<IntegrationDeleteResultDto>(`/api/integrations/${encodeURIComponent(provider)}`, {
    method: "DELETE",
    body: { idempotencyKey },
  });
}

// Lee saldos con las credenciales guardadas. No guarda nada.
export function testIntegration(provider: IntegrationProvider): Promise<IntegrationPreviewDto> {
  return apiRequest<IntegrationPreviewDto>(`/api/integrations/${encodeURIComponent(provider)}/test`, { method: "POST" });
}

export function syncIntegration(provider: IntegrationProvider): Promise<IntegrationSyncResultDto> {
  return apiRequest<IntegrationSyncResultDto>(`/api/integrations/${encodeURIComponent(provider)}/sync`, { method: "POST" });
}

// Portafolios sincronizados que se pueden renombrar (IBKR).
export function listIntegrationAccounts(provider: IntegrationProvider): Promise<IntegrationAccountDto[]> {
  return apiRequest<IntegrationAccountDto[]>(`/api/integrations/${encodeURIComponent(provider)}/accounts`);
}

// Cambia el nombre visible de un portafolio. La sincronización no vuelve a cambiarlo.
export function renameIntegrationAccount(
  provider: IntegrationProvider,
  accountId: string,
  name: string,
  idempotencyKey: string,
): Promise<IntegrationAccountDto> {
  return apiRequest<IntegrationAccountDto>(
    `/api/integrations/${encodeURIComponent(provider)}/accounts/${encodeURIComponent(accountId)}`,
    { method: "PATCH", body: { name, idempotencyKey } },
  );
}

// ---------- Asistente con Gemini ----------

export function listAssistantThreads(): Promise<AssistantThreadDto[]> {
  return apiRequest<AssistantThreadDto[]>("/api/assistant/threads");
}

export function createAssistantThread(): Promise<AssistantThreadDto> {
  return apiRequest<AssistantThreadDto>("/api/assistant/threads", { method: "POST", body: {} });
}

export function getAssistantThread(id: string): Promise<AssistantThreadDetailDto> {
  return apiRequest<AssistantThreadDetailDto>(`/api/assistant/threads/${encodeURIComponent(id)}`);
}

export function deleteAssistantThread(id: string): Promise<{ deleted: true }> {
  return apiRequest<{ deleted: true }>(`/api/assistant/threads/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ---------- Puntaje crediticio (orientativo) ----------

export function getCreditScores(): Promise<CreditScoreSummaryDto> {
  return apiRequest<CreditScoreSummaryDto>("/api/credit-scores");
}

export function createCreditScore(body: Omit<CreateCreditScoreInput, "idempotencyKey">): Promise<CreditScoreDto> {
  return apiRequest<CreditScoreDto>("/api/credit-scores", {
    method: "POST",
    body: { ...body, idempotencyKey: newIdempotencyKey() },
  });
}

export function updateCreditScore(id: string, body: Omit<UpdateCreditScoreInput, "idempotencyKey">): Promise<CreditScoreDto> {
  return apiRequest<CreditScoreDto>(`/api/credit-scores/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { ...body, idempotencyKey: newIdempotencyKey() },
  });
}

export function deleteCreditScore(id: string): Promise<{ deleted: true; id: string }> {
  return apiRequest<{ deleted: true; id: string }>(`/api/credit-scores/${encodeURIComponent(id)}`, {
    method: "DELETE",
    body: { idempotencyKey: newIdempotencyKey() },
  });
}

// ---------- Renta (M6) ----------

// Borrador del año (sin año: el año por defecto del servidor). Sincroniza los pendientes.
export function getRentaDraft(year?: number): Promise<RentaDraftResponse> {
  return apiRequest<RentaDraftResponse>(year === undefined ? "/api/renta" : `/api/renta?year=${year}`);
}

// Pendientes abiertos de Renta. Con year, solo los de ese año.
export function listTaxPendings(year?: number): Promise<TaxPendingsResponse> {
  const query = year === undefined ? "" : `?${new URLSearchParams({ year: String(year) })}`;
  return apiRequest<TaxPendingsResponse>(`/api/renta/pendings${query}`);
}

export function answerTaxPending(
  id: string,
  body: Omit<AnswerTaxPendingInput, "idempotencyKey">,
): Promise<{ result: TaxPendingItem; replayed: boolean; auditLogId: string }> {
  return apiRequest(`/api/renta/pendings/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    body: { ...body, idempotencyKey: newIdempotencyKey() },
  });
}

export function classifyTransaction(
  id: string,
  body: Omit<ClassifyTransactionInput, "idempotencyKey">,
): Promise<{ replayed: boolean; auditLogId: string }> {
  return apiRequest(`/api/renta/transactions/${encodeURIComponent(id)}/classify`, {
    method: "POST",
    body: { ...body, idempotencyKey: newIdempotencyKey() },
  });
}

export function rentaExportUrl(year: number): string {
  return `/api/renta/export?${new URLSearchParams({ year: String(year), format: "csv" })}`;
}

import { randomUUID } from "node:crypto";
import { IdempotencyKeySchema, IntegrationProviderSchema, type IntegrationProvider } from "@lino/contracts";
import { ApiError } from "../errors";

export interface ProviderRouteContext {
  params: Promise<{ provider: string }>;
}

// Proveedor de la ruta. Un valor desconocido responde 404, igual que una ruta inexistente.
export async function providerFrom(context: ProviderRouteContext): Promise<IntegrationProvider> {
  const { provider } = await context.params;
  const parsed = IntegrationProviderSchema.safeParse(provider);
  if (!parsed.success) throw new ApiError(404, "No encontrado");
  return parsed.data;
}

// Cuerpo opcional con idempotencyKey. Sin clave, la sincronización recibe una nueva.
export async function optionalIdempotencyKey(request: Request): Promise<string> {
  const text = await request.text();
  if (text.trim() === "") return `ui-${randomUUID()}`;

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApiError(400, "El cuerpo debe ser JSON válido");
  }
  const key = typeof raw === "object" && raw !== null ? (raw as { idempotencyKey?: unknown }).idempotencyKey : undefined;
  if (key === undefined) return `ui-${randomUUID()}`;

  const parsed = IdempotencyKeySchema.safeParse(key);
  if (!parsed.success) throw new ApiError(400, "Datos inválidos", ["idempotencyKey: clave no válida"]);
  return parsed.data;
}

import type { ModuleId, z } from "@lino/contracts";
import type { DbTransaction } from "@lino/db";
import type { AuditActor, WriteResult } from "../audit";

// Esquema de entrada de una herramienta. Es un objeto Zod, así que el SDK MCP lo convierte a JSON Schema.
export type ToolInputSchema = z.ZodObject;

// Contexto de ejecución: transacción con RLS ya fijada para el usuario y quién actúa.
export interface McpToolContext {
  tx: DbTransaction;
  userId: string;
  actor: AuditActor;
}

interface McpToolBase<S extends ToolInputSchema> {
  name: string;
  module: ModuleId;
  description: string;
  inputSchema: S;
}

// Lectura: no cambia datos y no pasa por la confirmación del asistente.
export interface McpReadTool<S extends ToolInputSchema = ToolInputSchema> extends McpToolBase<S> {
  scope: "lino:read";
  execute(ctx: McpToolContext, input: z.infer<S>): Promise<unknown>;
}

// Escritura: solo toca la base de datos de Lino. Siempre lleva idempotencyKey en la entrada.
// Se guarda como propuesta si el usuario pide confirmar las escrituras.
export interface McpWriteTool<S extends ToolInputSchema = ToolInputSchema> extends McpToolBase<S> {
  scope: "lino:write";
  summarize(input: z.infer<S>): string;
  execute(ctx: McpToolContext, input: z.infer<S>): Promise<WriteResult<unknown>>;
}

export type McpTool = McpReadTool | McpWriteTool;

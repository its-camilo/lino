import type { ModuleId, z } from "@lino/contracts";
import type { Db, DbTransaction } from "@lino/db";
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

interface McpWriteBase<S extends ToolInputSchema> extends McpToolBase<S> {
  scope: "lino:write";
  summarize(input: z.infer<S>): string;
}

// Escritura: solo toca la base de datos de Lino. Siempre lleva idempotencyKey en la entrada.
// Corre dentro de la transacción de la herramienta. Se guarda como propuesta si el usuario pide confirmar.
export interface McpTxWriteTool<S extends ToolInputSchema = ToolInputSchema> extends McpWriteBase<S> {
  execute(ctx: McpToolContext, input: z.infer<S>): Promise<WriteResult<unknown>>;
}

// Escritura que llama a APIs externas (p. ej. sincronizar un broker). No puede correr dentro de una
// transacción: abre las suyas con db. Su bitácora y su idempotencia van igual que en las demás.
export interface McpExternalWriteTool<S extends ToolInputSchema = ToolInputSchema> extends McpWriteBase<S> {
  external: {
    run(db: Db, ctx: { userId: string; actor: AuditActor }, input: z.infer<S>): Promise<WriteResult<unknown>>;
  };
}

export type McpWriteTool<S extends ToolInputSchema = ToolInputSchema> = McpTxWriteTool<S> | McpExternalWriteTool<S>;

export function isExternalWrite(tool: McpWriteTool): tool is McpExternalWriteTool {
  return "external" in tool;
}

export type McpTool = McpReadTool | McpWriteTool;

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Db } from "@lino/db";
import { ApiError } from "../errors";
import { type McpCaller, runMcpTool } from "./run-tool";
import type { McpTool } from "./types";

export interface BuildMcpServerOptions {
  db: Db;
  caller: McpCaller;
  tools: readonly McpTool[];
}

// Mensaje seguro para el cliente MCP. Los errores inesperados no revelan detalles.
export function toolErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "23514") return error instanceof Error ? error.message : "Dato no válido";
  if (code === "23505") return "Ya existe un registro igual";

  console.error("Error no controlado en una herramienta MCP:", error instanceof Error ? error.message : "desconocido");
  return "Error interno del servidor";
}

// Servidor MCP por petición. Solo registra las herramientas que recibe, ya filtradas por módulo.
export function buildMcpServer({ db, caller, tools }: BuildMcpServerOptions): McpServer {
  const server = new McpServer({ name: "lino", version: "0.2.0" });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args) => {
        try {
          const payload = await runMcpTool(db, tool, caller, args);
          return { content: [{ type: "text", text: JSON.stringify(payload) }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: toolErrorMessage(error) }] };
        }
      },
    );
  }

  return server;
}

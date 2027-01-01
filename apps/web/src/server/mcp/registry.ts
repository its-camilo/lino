import { isModuleEnabled, type ModuleEnv } from "@lino/core";
import { analysisTools } from "./tools/analisis";
import { cuentasTools } from "./tools/cuentas";
import { integracionesTools } from "./tools/integraciones";
import { inicioTools } from "./tools/inicio";
import { perfilTools } from "./tools/perfil";
import { rentaTools } from "./tools/renta";
import type { McpTool, McpWriteTool } from "./types";

// Todas las herramientas del MCP, agrupadas por módulo. Agregar un módulo = agregar su lista aquí.
export const ALL_MCP_TOOLS: readonly McpTool[] = [
  ...inicioTools,
  ...cuentasTools,
  ...analysisTools,
  ...integracionesTools,
  ...perfilTools,
  ...rentaTools,
];

// Solo las herramientas de módulos encendidos. Un módulo apagado no se registra ni aparece en tools/list.
export function enabledMcpTools(env: ModuleEnv): McpTool[] {
  return ALL_MCP_TOOLS.filter((tool) => isModuleEnabled(tool.module, env));
}

export function findEnabledWriteTool(name: string, env: ModuleEnv): McpWriteTool | undefined {
  const tool = enabledMcpTools(env).find((candidate) => candidate.name === name);
  return tool?.scope === "lino:write" ? tool : undefined;
}

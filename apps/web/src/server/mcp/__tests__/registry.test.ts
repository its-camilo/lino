import { describe, expect, it } from "vitest";
import { ALL_MCP_TOOLS, enabledMcpTools, findEnabledWriteTool } from "../registry";

const names = (env: Record<string, string | undefined>) => enabledMcpTools(env).map((tool) => tool.name);

describe("registro modular de herramientas MCP", () => {
  it("con los módulos por defecto expone las herramientas de inicio, cuentas y perfil", () => {
    const exposed = names({});
    expect(exposed).toEqual(expect.arrayContaining(["get_net_worth", "list_accounts", "upsert_account", "reorder_accounts", "list_audit_logs"]));
  });

  it("un módulo apagado no registra ni expone sus herramientas", () => {
    const exposed = names({ MODULE_CUENTAS: "false" });
    for (const tool of ALL_MCP_TOOLS.filter((candidate) => candidate.module === "cuentas")) {
      expect(exposed).not.toContain(tool.name);
    }
    expect(exposed).toContain("get_net_worth");
    expect(exposed).toContain("revert_audit_entry");
  });

  it("apagar perfil quita la reversión, y no se puede ejecutar una propuesta de un módulo apagado", () => {
    const env = { MODULE_PERFIL: "false" };
    expect(names(env)).not.toContain("revert_audit_entry");
    expect(findEnabledWriteTool("revert_audit_entry", env)).toBeUndefined();
    expect(findEnabledWriteTool("upsert_account", env)).toBeDefined();
  });

  it("nombres de herramienta únicos", () => {
    const all = ALL_MCP_TOOLS.map((tool) => tool.name);
    expect(new Set(all).size).toBe(all.length);
  });

  it("toda escritura exige idempotencyKey en su entrada", () => {
    for (const tool of ALL_MCP_TOOLS.filter((candidate) => candidate.scope === "lino:write")) {
      const shape = tool.inputSchema.shape as Record<string, unknown>;
      expect(shape, tool.name).toHaveProperty("idempotencyKey");
    }
  });

  it("findEnabledWriteTool no devuelve lecturas", () => {
    expect(findEnabledWriteTool("list_accounts", {})).toBeUndefined();
  });
});

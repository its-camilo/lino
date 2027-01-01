import { describe, expect, it } from "vitest";
import { z } from "@lino/contracts";
import { enabledMcpTools, findEnabledWriteTool } from "../registry";

const ON = { MODULE_RENTA: "true" };
const RENTA_TOOLS = ["get_tax_draft", "list_tax_pendings", "answer_tax_pending", "classify_transaction"];

describe("herramientas MCP de Renta", () => {
  it("no aparecen con el módulo apagado (por defecto)", () => {
    const exposed = enabledMcpTools({}).map((tool) => tool.name);
    for (const name of RENTA_TOOLS) expect(exposed).not.toContain(name);
    expect(findEnabledWriteTool("answer_tax_pending", {})).toBeUndefined();
  });

  it("aparecen con MODULE_RENTA=true, con sus scopes", () => {
    const tools = enabledMcpTools(ON);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of RENTA_TOOLS) expect(byName.has(name), name).toBe(true);
    expect(byName.get("get_tax_draft")?.scope).toBe("lino:read");
    expect(byName.get("list_tax_pendings")?.scope).toBe("lino:read");
    expect(byName.get("answer_tax_pending")?.scope).toBe("lino:write");
    expect(byName.get("classify_transaction")?.scope).toBe("lino:write");
  });

  it("las escrituras de Renta son ejecutables solo con el módulo encendido", () => {
    expect(findEnabledWriteTool("classify_transaction", ON)).toBeDefined();
    expect(findEnabledWriteTool("classify_transaction", {})).toBeUndefined();
  });

  it("todos los esquemas de Renta se convierten a JSON Schema (MCP y Gemini)", () => {
    for (const tool of enabledMcpTools(ON).filter((candidate) => candidate.module === "renta")) {
      expect(() => z.toJSONSchema(tool.inputSchema, { io: "input", unrepresentable: "any" }), tool.name).not.toThrow();
    }
  });

  it("las escrituras de Renta piden idempotencyKey", () => {
    for (const name of ["answer_tax_pending", "classify_transaction"]) {
      const tool = findEnabledWriteTool(name, ON);
      expect(tool, name).toBeDefined();
      expect(tool?.inputSchema.shape, name).toHaveProperty("idempotencyKey");
    }
  });
});

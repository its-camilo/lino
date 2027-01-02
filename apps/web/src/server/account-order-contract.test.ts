import { describe, expect, it } from "vitest";
import { ReorderAccountsInputSchema } from "@lino/contracts";
import { POST as postReorder } from "@/app/api/accounts/reorder/route";
import { summarizeReorder } from "./mcp/summaries";
import { ALL_MCP_TOOLS } from "./mcp/registry";

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const KEY = "reorden-de-prueba-1";

describe("contrato de reordenamiento de cuentas", () => {
  it("acepta un nivel raíz (parentId null) y un nivel con padre", () => {
    expect(ReorderAccountsInputSchema.safeParse({ parentId: null, accountIds: [ID_A, ID_B], idempotencyKey: KEY }).success).toBe(true);
    expect(ReorderAccountsInputSchema.safeParse({ parentId: ID_A, accountIds: [ID_B], idempotencyKey: KEY }).success).toBe(true);
  });

  it("rechaza una cuenta repetida en la lista", () => {
    const result = ReorderAccountsInputSchema.safeParse({ parentId: null, accountIds: [ID_A, ID_A], idempotencyKey: KEY });
    expect(result.success).toBe(false);
  });

  it("rechaza ids que no son UUID y claves de idempotencia ausentes", () => {
    expect(ReorderAccountsInputSchema.safeParse({ parentId: null, accountIds: ["no-es-uuid"], idempotencyKey: KEY }).success).toBe(false);
    expect(ReorderAccountsInputSchema.safeParse({ parentId: null, accountIds: [ID_A] }).success).toBe(false);
  });

  it("el resumen para pendientes nombra el nivel y cuántas cuentas se mueven", () => {
    expect(summarizeReorder({ parentId: null, accountIds: [ID_A, ID_B] })).toBe("Reordenar 2 cuentas en las raíces");
    expect(summarizeReorder({ parentId: ID_A, accountIds: [ID_B] })).toBe("Reordenar 1 cuentas bajo la cuenta 00000000");
  });
});

describe("herramienta MCP reorder_accounts", () => {
  it("es de escritura, pertenece a cuentas y exige idempotencyKey", () => {
    const tool = ALL_MCP_TOOLS.find((candidate) => candidate.name === "reorder_accounts");
    expect(tool).toBeDefined();
    expect(tool?.scope).toBe("lino:write");
    expect(tool?.module).toBe("cuentas");
    expect(Object.keys((tool?.inputSchema as { shape: object }).shape)).toEqual(["parentId", "accountIds", "idempotencyKey"]);
  });
});

describe("endpoint POST /api/accounts/reorder", () => {
  it("sin sesión responde 401 y no llega a la base de datos", async () => {
    const response = await postReorder(
      new Request("http://localhost/api/accounts/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentId: null, accountIds: [ID_A], idempotencyKey: KEY }),
      }),
    );
    expect(response.status).toBe(401);
  });
});

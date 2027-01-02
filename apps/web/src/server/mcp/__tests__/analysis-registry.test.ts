import { describe, expect, it } from "vitest";
import { enabledMcpTools } from "../registry";

const names = (env: Record<string, string | undefined>) => enabledMcpTools(env).map((tool) => tool.name);

describe("herramientas de análisis en el MCP", () => {
  it("el módulo analisis viene apagado por defecto: sus herramientas no aparecen", () => {
    expect(names({})).not.toContain("get_variation_attribution");
    expect(names({})).not.toContain("get_performance_metrics");
  });

  it("con MODULE_ANALISIS=true expone las dos herramientas de lectura", () => {
    const exposed = names({ MODULE_ANALISIS: "true" });
    expect(exposed).toContain("get_variation_attribution");
    expect(exposed).toContain("get_performance_metrics");
  });

  it("las de variación son solo lectura; el puntaje crediticio tiene lectura y escrituras", () => {
    const scopes = Object.fromEntries(
      enabledMcpTools({ MODULE_ANALISIS: "true" })
        .filter((tool) => tool.module === "analisis")
        .map((tool) => [tool.name, tool.scope]),
    );
    expect(scopes).toEqual({
      get_variation_attribution: "lino:read",
      get_performance_metrics: "lino:read",
      list_credit_scores: "lino:read",
      upsert_credit_score: "lino:write",
      delete_credit_score: "lino:write",
    });
  });
});

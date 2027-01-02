import { AnalysisQuerySchema } from "@lino/contracts";
import { buildAnalysis } from "../../analysis";
import { getNativeCurrency } from "../../settings";
import type { McpReadTool, McpTool } from "../types";

const getVariationAttribution: McpReadTool<typeof AnalysisQuerySchema> = {
  name: "get_variation_attribution",
  module: "analisis",
  scope: "lino:read",
  description:
    "Variación del patrimonio del periodo (1S, 1M, MTD, 1A, YTD o custom con from y to): texto, componentes por tamaño, árbol de aportes por nodo y activo, efecto cambiario, flujos externos y residuo.",
  inputSchema: AnalysisQuerySchema,
  execute: async ({ tx, userId }, input) => {
    const nativeCurrency = await getNativeCurrency(tx, userId);
    const analysis = await buildAnalysis(tx, userId, input, nativeCurrency, new Date().toISOString());
    return {
      period: analysis.period,
      status: analysis.status,
      message: analysis.message,
      startValue: analysis.startValue,
      endValue: analysis.endValue,
      change: analysis.change,
      changePct: analysis.changePct,
      text: analysis.text,
      components: analysis.components,
      attribution: analysis.attribution,
    };
  },
};

const getPerformanceMetrics: McpReadTool<typeof AnalysisQuerySchema> = {
  name: "get_performance_metrics",
  module: "analisis",
  scope: "lino:read",
  description:
    "Métricas del periodo: indicadores de riesgo y rendimiento del patrimonio total y de cada cuenta (TWR, CAGR, volatilidad, Sharpe, Sortino, drawdown máximo con duración, Calmar, mejor y peor día, días positivos) con su tasa libre de riesgo y la fecha de la fuente; proyección a 1 año y previsión. Un indicador sin datos suficientes trae status insufficient con los días que faltan.",
  inputSchema: AnalysisQuerySchema,
  execute: async ({ tx, userId }, input) => {
    const nativeCurrency = await getNativeCurrency(tx, userId);
    const analysis = await buildAnalysis(tx, userId, input, nativeCurrency, new Date().toISOString());
    return {
      period: analysis.period,
      status: analysis.status,
      message: analysis.message,
      risk: analysis.risk,
      metrics: analysis.metrics,
      forecast: analysis.forecast,
    };
  },
};

export const analysisTools: readonly McpTool[] = [getVariationAttribution, getPerformanceMetrics];

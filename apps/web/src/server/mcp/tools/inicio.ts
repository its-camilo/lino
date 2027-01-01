import { DateOnlySchema, OverviewQuerySchema, SnapshotsQuerySchema, z } from "@lino/contracts";
import { bogotaDate } from "@lino/core";
import { buildOverview } from "../../overview";
import { loadFxRates, latestUsdCopRate } from "../../fx";
import { listDailySnapshots } from "../../snapshots";
import { getNativeCurrency } from "../../settings";
import type { McpReadTool, McpTool } from "../types";

const getNetWorth: McpReadTool<typeof OverviewQuerySchema> = {
  name: "get_net_worth",
  module: "inicio",
  scope: "lino:read",
  description:
    "Saldo actual (bruto, deuda, neto y poder de compra) y variación del periodo: 1S, 1M, MTD, 1A, YTD o custom con from y to.",
  inputSchema: OverviewQuerySchema,
  execute: async ({ tx, userId }, input) => {
    const nativeCurrency = await getNativeCurrency(tx, userId);
    return buildOverview(tx, userId, input, nativeCurrency, new Date().toISOString());
  },
};

const getSnapshots: McpReadTool<typeof SnapshotsQuerySchema> = {
  name: "get_snapshots",
  module: "inicio",
  scope: "lino:read",
  description: "Snapshots diarios guardados, del más reciente al más antiguo. Filtros opcionales from y to (YYYY-MM-DD).",
  inputSchema: SnapshotsQuerySchema,
  execute: ({ tx, userId }, input) => listDailySnapshots(tx, userId, input),
};

const getFxRates: McpReadTool<z.ZodObject<{ asOf: z.ZodOptional<typeof DateOnlySchema> }>> = {
  name: "get_fx_rates",
  module: "inicio",
  scope: "lino:read",
  description: "Última tasa conocida de cada par de monedas hasta una fecha (por defecto hoy, en Bogotá) y la TRM USD/COP.",
  inputSchema: z.strictObject({ asOf: DateOnlySchema.optional() }),
  execute: async ({ tx }, input) => {
    const asOf = input.asOf ?? bogotaDate(new Date().toISOString());
    return {
      asOf,
      rates: await loadFxRates(tx, asOf),
      trm: await latestUsdCopRate(tx, asOf),
    };
  },
};

export const inicioTools: readonly McpTool[] = [getNetWorth, getSnapshots, getFxRates];

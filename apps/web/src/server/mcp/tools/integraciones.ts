import { SyncIntegrationInputSchema, z } from "@lino/contracts";
import { listHoldingsByAccount, PROVIDER_NAMES, readIntegrationStatus, syncIntegration } from "../../integrations/service";
import type { McpReadTool, McpWriteTool } from "../types";

const EmptyInput = z.strictObject({});

const listHoldings: McpReadTool<typeof EmptyInput> = {
  name: "list_holdings",
  module: "integraciones",
  scope: "lino:read",
  description:
    "Holdings de las cuentas sincronizadas con Binance o IBKR, agrupados por cuenta: cantidad, precio USD, valor USD y valor en moneda nativa (null si falta tasa o precio).",
  inputSchema: EmptyInput,
  execute: async ({ tx, userId }) => listHoldingsByAccount(tx, userId),
};

const getIntegrationStatus: McpReadTool<typeof EmptyInput> = {
  name: "get_integration_status",
  module: "integraciones",
  scope: "lino:read",
  description:
    "Estado de Binance e IBKR: si está configurado, últimos 4 caracteres de la clave, última sincronización, último error y vencimiento del token. Nunca devuelve secretos.",
  inputSchema: EmptyInput,
  execute: ({ tx, userId }) => readIntegrationStatus(tx, userId),
};

const syncIntegrationTool: McpWriteTool<typeof SyncIntegrationInputSchema> = {
  name: "sync_integration",
  module: "integraciones",
  scope: "lino:write",
  description:
    "Sincroniza Binance o IBKR con Lino: lee saldos del proveedor (solo lectura) y reemplaza los holdings y saldos de sus cuentas. Con la confirmación activa, la lectura ocurre al aprobar la propuesta.",
  inputSchema: SyncIntegrationInputSchema,
  summarize: (input) => `Sincronizar ${PROVIDER_NAMES[input.provider]} con Lino: lee saldos y reemplaza los de sus cuentas`,
  external: {
    run: (db, ctx, input) => syncIntegration(db, ctx.userId, input.provider, input.idempotencyKey, ctx.actor),
  },
};

export const integracionesTools = [listHoldings, getIntegrationStatus, syncIntegrationTool] as const;

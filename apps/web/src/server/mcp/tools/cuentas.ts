import {
  CreateTransactionInputSchema,
  ListTransactionsFilterSchema,
  ReorderAccountsInputSchema,
  UpdateCardDebtInputSchema,
  UpdateManualBalanceInputSchema,
  UpdateTransactionInputSchema,
  UpsertAccountMcpInputSchema,
  UpsertCdtMcpInputSchema,
  z,
} from "@lino/contracts";
import { bogotaDate } from "@lino/core";
import {
  buildAccountsResponse,
  listActiveAccounts,
  reorderAccounts,
  updateCardDebt,
  updateManualBalance,
  upsertAccountMcp,
  upsertCdtMcp,
} from "../../accounts";
import { loadFxRates } from "../../fx";
import { createTransaction, listTransactionsFiltered, updateTransaction } from "../../transactions";
import { getNativeCurrency } from "../../settings";
import type { McpReadTool, McpTool, McpWriteTool } from "../types";
import {
  summarizeAccountUpsert,
  summarizeCardDebt,
  summarizeCdtUpsert,
  summarizeManualBalance,
  summarizeReorder,
  summarizeTransaction,
  summarizeTransactionUpdate,
} from "../summaries";

const listAccounts: McpReadTool = {
  name: "list_accounts",
  module: "cuentas",
  scope: "lino:read",
  description: "Devuelve el árbol de cuentas con saldos por nodo y totales sin doble conteo, y la lista plana.",
  inputSchema: z.strictObject({}),
  async execute({ tx, userId }) {
    const nativeCurrency = await getNativeCurrency(tx, userId);
    const rates = await loadFxRates(tx, bogotaDate(new Date().toISOString()));
    return buildAccountsResponse(await listActiveAccounts(tx, userId), rates, nativeCurrency);
  },
};

const listTransactions: McpReadTool<typeof ListTransactionsFilterSchema> = {
  name: "list_transactions",
  module: "cuentas",
  scope: "lino:read",
  description:
    "Lista movimientos, del más reciente al más antiguo. Filtros opcionales: accountId, type, category, from y to (YYYY-MM-DD, días de Bogotá), search y limit.",
  inputSchema: ListTransactionsFilterSchema,
  execute: ({ tx }, input) => listTransactionsFiltered(tx, input),
};

const upsertAccount: McpWriteTool<typeof UpsertAccountMcpInputSchema> = {
  name: "upsert_account",
  module: "cuentas",
  scope: "lino:write",
  description:
    "Crea una cuenta (sin id; exige name, kind y currency) o actualiza una existente (con id; solo cambian los campos enviados). annualRateEa (decimal, 0.094 = 9,4 % E.A.) solo aplica a cajitas; null la quita. Los CDT van en upsert_cdt.",
  inputSchema: UpsertAccountMcpInputSchema,
  summarize: (input) => summarizeAccountUpsert(input),
  execute: ({ tx, userId, actor }, input) => upsertAccountMcp(tx, userId, input, actor),
};

// Funciona también con cuentas sincronizadas: el orden lo decide el usuario, no la integración.
const reorderAccountsTool: McpWriteTool<typeof ReorderAccountsInputSchema> = {
  name: "reorder_accounts",
  module: "cuentas",
  scope: "lino:write",
  description:
    "Fija el orden de las cuentas de un nivel. parentId es la cuenta padre (null para las raíces). accountIds debe traer todas las cuentas activas de ese nivel, una vez cada una, en el orden nuevo. Sirve para cuentas sincronizadas.",
  inputSchema: ReorderAccountsInputSchema,
  summarize: (input) => summarizeReorder(input),
  execute: ({ tx, userId, actor }, input) => reorderAccounts(tx, userId, input, actor),
};

const upsertCdt: McpWriteTool<typeof UpsertCdtMcpInputSchema> = {
  name: "upsert_cdt",
  module: "cuentas",
  scope: "lino:write",
  description: "Crea un CDT bajo su cuenta o cajita padre (parentId), o actualiza uno existente (con id).",
  inputSchema: UpsertCdtMcpInputSchema,
  summarize: (input) => summarizeCdtUpsert(input),
  execute: ({ tx, userId, actor }, input) => upsertCdtMcp(tx, userId, input, actor),
};

const updateBalance: McpWriteTool<typeof UpdateManualBalanceInputSchema> = {
  name: "update_manual_balance",
  module: "cuentas",
  scope: "lino:write",
  description: "Fija el saldo propio de una cuenta de activo (no pasivos) en el monto indicado.",
  inputSchema: UpdateManualBalanceInputSchema,
  summarize: (input) => summarizeManualBalance(input),
  execute: ({ tx, userId, actor }, input) => updateManualBalance(tx, userId, input, actor),
};

const updateCard: McpWriteTool<typeof UpdateCardDebtInputSchema> = {
  name: "update_card_debt",
  module: "cuentas",
  scope: "lino:write",
  description: "Fija la deuda actual de un pasivo (tarjeta o crédito) y, si aplica, su cupo.",
  inputSchema: UpdateCardDebtInputSchema,
  summarize: (input) => summarizeCardDebt(input),
  execute: ({ tx, userId, actor }, input) => updateCardDebt(tx, userId, input, actor),
};

const createTransactionTool: McpWriteTool<typeof CreateTransactionInputSchema> = {
  name: "create_transaction",
  module: "cuentas",
  scope: "lino:write",
  description:
    "Registra un movimiento (income, expense, transfer, yield, fee o valuation_adjustment) y actualiza los saldos de sus cuentas.",
  inputSchema: CreateTransactionInputSchema,
  summarize: (input) => summarizeTransaction(input),
  execute: ({ tx, userId, actor }, input) => createTransaction(tx, userId, input, actor),
};

const updateTransactionTool: McpWriteTool<typeof UpdateTransactionInputSchema> = {
  name: "update_transaction",
  module: "cuentas",
  scope: "lino:write",
  description: "Edita un movimiento por id. Los saldos de sus cuentas se recalculan y la reversión queda en la bitácora.",
  inputSchema: UpdateTransactionInputSchema,
  summarize: (input) => summarizeTransactionUpdate(input),
  execute: ({ tx, userId, actor }, input) => updateTransaction(tx, userId, input.id, input, actor),
};

export const cuentasTools: readonly McpTool[] = [
  listAccounts,
  listTransactions,
  upsertAccount,
  upsertCdt,
  updateBalance,
  updateCard,
  reorderAccountsTool,
  createTransactionTool,
  updateTransactionTool,
];

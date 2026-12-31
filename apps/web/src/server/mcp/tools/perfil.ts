import {
  ListAuditLogsQuerySchema,
  ListPendingWritesQuerySchema,
  RevertAuditEntryInputSchema,
} from "@lino/contracts";
import { listAuditLogs } from "../../audit";
import { revertAuditEntry } from "../../audit-revert";
import { listPendingWrites } from "../../pending-writes";
import type { McpReadTool, McpTool, McpWriteTool } from "../types";
import { summarizeRevert } from "../summaries";

const listAuditLogsTool: McpReadTool<typeof ListAuditLogsQuerySchema> = {
  name: "list_audit_logs",
  module: "perfil",
  scope: "lino:read",
  description: "Bitácora de escrituras, de la más reciente a la más antigua. includeReverted=false oculta las ya revertidas.",
  inputSchema: ListAuditLogsQuerySchema,
  execute: ({ tx }, input) => listAuditLogs(tx, input),
};

const listPendingWritesTool: McpReadTool<typeof ListPendingWritesQuerySchema> = {
  name: "list_pending_writes",
  module: "perfil",
  scope: "lino:read",
  description: "Propuestas de escritura, con estado pending, approved o rejected. Filtro opcional status.",
  inputSchema: ListPendingWritesQuerySchema,
  execute: ({ tx }, input) => listPendingWrites(tx, input.status),
};

const revertAuditEntryTool: McpWriteTool<typeof RevertAuditEntryInputSchema> = {
  name: "revert_audit_entry",
  module: "perfil",
  scope: "lino:write",
  description: "Revierte de forma atómica una entrada de la bitácora y la marca como revertida.",
  inputSchema: RevertAuditEntryInputSchema,
  summarize: (input) => summarizeRevert(input),
  execute: ({ tx, userId, actor }, input) =>
    revertAuditEntry(tx, userId, input.auditId, input.idempotencyKey, actor),
};

export const perfilTools: readonly McpTool[] = [listAuditLogsTool, listPendingWritesTool, revertAuditEntryTool];

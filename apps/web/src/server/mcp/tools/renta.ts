import {
  AnswerTaxPendingFields,
  ClassifyTransactionFields,
  IdSchema,
  refineAnswerTaxPending,
  TaxYearSchema,
  z,
} from "@lino/contracts";
import { answerTaxPending, classifyTransaction, listTaxPendings, readRentaDraft } from "../../renta";
import type { McpReadTool, McpTool, McpWriteTool } from "../types";

// Herramientas de Renta. Las lecturas no sincronizan pendientes: ven lo que ya está guardado.
const GetTaxDraftInput = z.strictObject({ year: TaxYearSchema });

const ListTaxPendingsInput = z.strictObject({
  year: TaxYearSchema.optional(),
  status: z.enum(["open", "resolved", "dismissed", "all"]).default("open"),
});

const AnswerTaxPendingInput = z
  .strictObject({ pendingId: IdSchema, ...AnswerTaxPendingFields })
  .superRefine(refineAnswerTaxPending);

const ClassifyTransactionInput = z.strictObject({ transactionId: IdSchema, ...ClassifyTransactionFields });

const getTaxDraft: McpReadTool<typeof GetTaxDraftInput> = {
  name: "get_tax_draft",
  module: "renta",
  scope: "lino:read",
  description:
    "Borrador de apoyo para la declaración de renta de un año gravable: topes de obligación, líneas del borrador 210 con fórmula y artículo del ET, comparación patrimonial, exógena propia, supuestos y pendientes abiertos. No es asesoría definitiva.",
  inputSchema: GetTaxDraftInput,
  execute: ({ tx, userId }, input) => readRentaDraft(tx, userId, input.year, new Date().toISOString(), { sync: false }),
};

const listTaxPendingsTool: McpReadTool<typeof ListTaxPendingsInput> = {
  name: "list_tax_pendings",
  module: "renta",
  scope: "lino:read",
  description:
    "Pendientes de Renta: preguntas sobre movimientos o patrimonio que faltan para el borrador. Filtros opcionales: year y status (open, resolved, dismissed o all; por defecto open).",
  inputSchema: ListTaxPendingsInput,
  execute: async ({ tx, userId }, input) => ({
    items: await listTaxPendings(tx, userId, { year: input.year, status: input.status }),
  }),
};

const answerTool: McpWriteTool<typeof AnswerTaxPendingInput> = {
  name: "answer_tax_pending",
  module: "renta",
  scope: "lino:write",
  description:
    "Responde o descarta un pendiente de Renta. Al resolver, puede cambiar la contraparte, la descripción o la categoría fiscal del movimiento asociado. Exige idempotencyKey.",
  inputSchema: AnswerTaxPendingInput,
  summarize: (input) => {
    const action = input.action === "dismiss" ? "Descartar" : "Resolver";
    const changes = input.transaction ? " y cambiar el movimiento asociado" : "";
    return `${action} pendiente de Renta${changes}`;
  },
  execute: ({ tx, userId, actor }, input) => answerTaxPending(tx, userId, input.pendingId, input, actor),
};

const classifyTool: McpWriteTool<typeof ClassifyTransactionInput> = {
  name: "classify_transaction",
  module: "renta",
  scope: "lino:write",
  description:
    "Asigna la categoría fiscal de Renta a un movimiento, y opcionalmente su contraparte o descripción. Cierra los pendientes que ya no apliquen. Exige idempotencyKey.",
  inputSchema: ClassifyTransactionInput,
  summarize: (input) => `Clasificar movimiento para Renta como ${input.taxCategory}`,
  execute: ({ tx, userId }, input) =>
    classifyTransaction(tx, userId, input.transactionId, input, new Date().toISOString()),
};

export const rentaTools: readonly McpTool[] = [getTaxDraft, listTaxPendingsTool, answerTool, classifyTool];

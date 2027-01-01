import { z } from "zod";

// Las apps definen esquemas (p. ej. entradas de herramientas MCP) sin dependencia directa de zod.
export { z };

// Contratos compartidos (web, API, MCP, iOS).
// Montos, tasas y FX van como texto decimal para no perder precisión (numeric en Postgres).
// Las tasas son fracciones: 0.105 equivale a 10,5 % E.A.

// ---------- Primitivos ----------

export const IdSchema = z.uuid();
export const DateOnlySchema = z.iso.date();
export const DateTimeSchema = z.iso.datetime();
export const IdempotencyKeySchema = z.string().min(8).max(128);

// Código ISO 4217 de 3 letras. COP y USD son los usados en M1.
export const CurrencyCodeSchema = z.string().regex(/^[A-Z]{3}$/, "Código de moneda ISO 4217 de 3 letras");

const DECIMAL = /^-?\d+(\.\d+)?$/;
const NON_NEGATIVE_DECIMAL = /^\d+(\.\d+)?$/;

export const DecimalSchema = z.string().regex(DECIMAL, "Número decimal inválido");
export const NonNegativeDecimalSchema = z.string().regex(NON_NEGATIVE_DECIMAL, "Número decimal no negativo");
export const PositiveDecimalSchema = NonNegativeDecimalSchema.refine((v) => Number(v) > 0, "Debe ser mayor que cero");
export const RateSchema = NonNegativeDecimalSchema.refine((v) => Number(v) <= 1, "La tasa debe estar entre 0 y 1");

// ---------- Preferencias y periodos ----------

export const ThemeSchema = z.enum(["claro", "oscuro", "buckme"]);
// Monedas nativas elegibles en M1.
export const NativeCurrencySchema = z.enum(["COP", "USD"]);
export const PeriodKeySchema = z.enum(["1S", "1M", "MTD", "1A", "YTD", "custom"]);
export const DataSourceSchema = z.enum(["manual", "binance", "ibkr"]);

export const OverviewQuerySchema = z
  .object({
    period: PeriodKeySchema.default("1M"),
    from: DateOnlySchema.optional(),
    to: DateOnlySchema.optional(),
  })
  .refine((q) => q.period !== "custom" || (q.from !== undefined && q.to !== undefined), {
    message: "El periodo personalizado requiere from y to",
  });

// ---------- Cuentas ----------

export const AccountKindSchema = z.enum([
  "cash",
  "bank",
  "virtual",
  "cajita",
  "cdt",
  "broker",
  "portfolio",
  "crypto",
  "credit_card",
  "loan",
]);

export const CdtStatusSchema = z.enum(["active", "matured", "cancelled"]);

export const CdtDetailSchema = z
  .object({
    principal: PositiveDecimalSchema,
    annualRateEa: RateSchema,
    termDays: z.number().int().positive(),
    startDate: DateOnlySchema,
    maturityDate: DateOnlySchema,
    withholdingTaxRate: RateSchema,
    status: CdtStatusSchema,
  })
  .refine((cdt) => cdt.maturityDate > cdt.startDate, {
    message: "El vencimiento debe ser posterior al inicio",
    path: ["maturityDate"],
  });

const AccountInputFields = z.strictObject({
  name: z.string().trim().min(1).max(120),
  kind: AccountKindSchema,
  parentId: IdSchema.nullish(),
  institution: z.string().trim().min(1).max(120).nullish(),
  currency: CurrencyCodeSchema,
  isLiability: z.boolean().optional(),
  // Saldo propio en moneda de la cuenta. Para pasivos se usa currentDebt.
  ownBalance: DecimalSchema.optional(),
  currentDebt: NonNegativeDecimalSchema.optional(),
  creditLimit: NonNegativeDecimalSchema.nullish(),
  cardType: z.string().trim().min(1).max(120).nullish(),
  billingDay: z.number().int().min(1).max(31).nullish(),
  dueDay: z.number().int().min(1).max(31).nullish(),
  cdt: CdtDetailSchema.optional(),
});

export const AccountSchema = z.object({
  id: IdSchema,
  name: z.string(),
  kind: AccountKindSchema,
  parentId: IdSchema.nullable(),
  institution: z.string().nullable(),
  currency: CurrencyCodeSchema,
  isLiability: z.boolean(),
  ownBalance: DecimalSchema,
  currentDebt: NonNegativeDecimalSchema.nullable(),
  creditLimit: NonNegativeDecimalSchema.nullable(),
  cardType: z.string().nullable(),
  billingDay: z.number().int().nullable(),
  dueDay: z.number().int().nullable(),
  source: DataSourceSchema,
  externalRef: z.string().nullable(),
  archivedAt: DateTimeSchema.nullable(),
  cdt: CdtDetailSchema.nullable(),
});

// Escrituras: idempotencyKey es obligatoria (spec 7.3).
// Un nodo de tipo cdt exige su detalle; los demás tipos no lo llevan.
function refineCdtDetail(input: { kind?: AccountKind; cdt?: CdtDetail }, ctx: z.RefinementCtx): void {
  if (input.kind === "cdt" && !input.cdt) {
    ctx.addIssue({ code: "custom", message: "Una cuenta tipo cdt requiere su detalle", path: ["cdt"] });
  }
  if (input.kind !== "cdt" && input.cdt) {
    ctx.addIssue({ code: "custom", message: "Solo una cuenta tipo cdt lleva detalle de CDT", path: ["cdt"] });
  }
}

export const CreateAccountInputSchema = AccountInputFields.extend({
  idempotencyKey: IdempotencyKeySchema,
}).superRefine(refineCdtDetail);


export const UpdateAccountInputSchema = AccountInputFields.partial().extend({
  id: IdSchema,
  idempotencyKey: IdempotencyKeySchema,
});

// Archivar una cuenta: soft delete. El DELETE lleva la clave de idempotencia en el cuerpo.
export const ArchiveAccountInputSchema = z.strictObject({
  id: IdSchema,
  idempotencyKey: IdempotencyKeySchema,
});

// ---------- Movimientos ----------

export const TransactionTypeSchema = z.enum([
  "income",
  "expense",
  "transfer",
  "yield",
  "fee",
  "valuation_adjustment",
]);

const TransactionFields = {
  type: TransactionTypeSchema,
  amount: DecimalSchema,
  currency: CurrencyCodeSchema,
  fxRateToNative: PositiveDecimalSchema.nullable(),
  occurredAt: DateTimeSchema,
  description: z.string().trim().min(1).max(280).nullable(),
  category: z.string().trim().min(1).max(80).nullable(),
  fromAccountId: IdSchema.nullable(),
  toAccountId: IdSchema.nullable(),
  counterparty: z.string().trim().min(1).max(160).nullable(),
  supportUrl: z.url().nullable(),
  taxCategory: z.string().trim().min(1).max(80).nullable(),
};

export const TransactionSchema = z.object({
  id: IdSchema,
  ...TransactionFields,
  transferGroupId: IdSchema.nullable(),
  source: DataSourceSchema,
  externalId: z.string().nullable(),
});

// Monto positivo salvo en ajustes de valoración, que pueden ser negativos.
// Origen y destino deben ser distintos cuando ambos vienen en la entrada.
function refineTransactionRules(
  input: { type?: TransactionType; amount?: string; fromAccountId?: string | null; toAccountId?: string | null },
  ctx: z.RefinementCtx,
): void {
  if (input.type !== undefined && input.type !== "valuation_adjustment" && input.amount !== undefined) {
    if (Number(input.amount) <= 0) {
      ctx.addIssue({ code: "custom", message: "El monto debe ser mayor que cero", path: ["amount"] });
    }
  }
  if (input.fromAccountId && input.fromAccountId === input.toAccountId) {
    ctx.addIssue({ code: "custom", message: "Origen y destino deben ser cuentas distintas", path: ["toAccountId"] });
  }
}

export const CreateTransactionInputSchema = z
  .strictObject({
    idempotencyKey: IdempotencyKeySchema,
    type: TransactionTypeSchema,
    amount: DecimalSchema,
    currency: CurrencyCodeSchema,
    fxRateToNative: PositiveDecimalSchema.nullish(),
    occurredAt: DateTimeSchema,
    description: z.string().trim().min(1).max(280).nullish(),
    category: z.string().trim().min(1).max(80).nullish(),
    fromAccountId: IdSchema.nullish(),
    toAccountId: IdSchema.nullish(),
    counterparty: z.string().trim().min(1).max(160).nullish(),
    supportUrl: z.url().nullish(),
    taxCategory: z.string().trim().min(1).max(80).nullish(),
  })
  .superRefine((input, ctx) => {
    // En la creación el tipo siempre viene, así que la regla del monto siempre aplica.
    refineTransactionRules(input, ctx);
  });

// Edición parcial de un movimiento. Las reglas de monto solo se comprueban si llegan
// tipo y monto juntos; si llega solo el monto, el servicio valida contra el tipo guardado.
export const UpdateTransactionInputSchema = z
  .strictObject(TransactionFields)
  .partial()
  .extend({ id: IdSchema, idempotencyKey: IdempotencyKeySchema })
  .superRefine((input, ctx) => refineTransactionRules(input, ctx));

export const TransactionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// Filtros de list_transactions (MCP). Las fechas son YYYY-MM-DD.
export const ListTransactionsFilterSchema = z
  .strictObject({
    accountId: IdSchema.optional(),
    type: TransactionTypeSchema.optional(),
    category: z.string().trim().min(1).max(80).optional(),
    from: DateOnlySchema.optional(),
    to: DateOnlySchema.optional(),
    search: z.string().trim().min(1).max(120).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .refine((f) => f.from === undefined || f.to === undefined || f.from <= f.to, {
    message: "La fecha inicial no puede ser posterior a la final",
    path: ["from"],
  });


// ---------- FX, snapshots y ajustes ----------

export const FxRateSchema = z.object({
  date: DateOnlySchema,
  baseCurrency: CurrencyCodeSchema,
  quoteCurrency: CurrencyCodeSchema,
  rate: PositiveDecimalSchema,
  source: z.string().min(1),
});

// Fila de la TRM oficial (datos.gov.co, dataset ceyp-9c7c). `valor` son COP por USD.
export const DatosGovTrmRowSchema = z.object({
  valor: PositiveDecimalSchema,
  vigenciadesde: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/, "Fecha de vigencia inválida"),
});

export const DailySnapshotSchema = z.object({
  date: DateOnlySchema,
  grossBalance: DecimalSchema,
  totalDebt: DecimalSchema,
  netWorth: DecimalSchema,
  availableCredit: DecimalSchema,
  buyingPower: DecimalSchema,
  netExternalFlow: DecimalSchema,
});

const userSettingsFields = {
  displayName: z.string().trim().min(1).max(120).nullable(),
  avatarUrl: z.url().nullable(),
  nativeCurrency: NativeCurrencySchema,
  theme: ThemeSchema,
  hideBalances: z.boolean(),
  aiConfirmWrites: z.boolean(),
};

export const UserSettingsSchema = z.object(userSettingsFields);

export const UpdateUserSettingsInputSchema = z
  .strictObject(userSettingsFields)
  .partial()
  .extend({ idempotencyKey: IdempotencyKeySchema });

// ---------- MCP de Lino (M2) ----------

export const McpScopeSchema = z.enum(["lino:read", "lino:write"]);

export const CreateMcpTokenInputSchema = z.strictObject({
  label: z.string().trim().min(1).max(80),
  scopes: z
    .array(McpScopeSchema)
    .min(1)
    .refine((s) => new Set(s).size === s.length, "Los scopes no pueden repetirse"),
});

export const McpTokenDtoSchema = z.object({
  id: IdSchema,
  label: z.string(),
  tokenPrefix: z.string(),
  scopes: z.array(McpScopeSchema).min(1),
  lastUsedAt: DateTimeSchema.nullable(),
  revokedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});

// Upsert de cuenta (no cdt, que tiene su propia herramienta). Sin id se crea y exige
// los campos base; con id se actualiza y solo cambian los campos enviados.
export const UpsertAccountMcpInputSchema = AccountInputFields.omit({ cdt: true })
  .partial()
  .extend({ id: IdSchema.optional(), idempotencyKey: IdempotencyKeySchema })
  .superRefine((input, ctx) => {
    if (input.id === undefined) {
      for (const field of ["name", "kind", "currency"] as const) {
        if (input[field] === undefined) {
          ctx.addIssue({ code: "custom", message: "Al crear una cuenta este campo es obligatorio", path: [field] });
        }
      }
    }
    if (input.kind === "cdt") {
      ctx.addIssue({ code: "custom", message: "Las cuentas tipo cdt se crean con upsert_cdt", path: ["kind"] });
    }
  });

// Upsert de nodo CDT. parentId es la cuenta o cajita donde vive el CDT.
export const UpsertCdtMcpInputSchema = z.strictObject({
  id: IdSchema.optional(),
  parentId: IdSchema,
  name: z.string().trim().min(1).max(120),
  institution: z.string().trim().min(1).max(120).nullish(),
  currency: CurrencyCodeSchema,
  cdt: CdtDetailSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const UpdateManualBalanceInputSchema = z.strictObject({
  accountId: IdSchema,
  ownBalance: DecimalSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const UpdateCardDebtInputSchema = z.strictObject({
  accountId: IdSchema,
  currentDebt: NonNegativeDecimalSchema,
  creditLimit: NonNegativeDecimalSchema.optional(),
  idempotencyKey: IdempotencyKeySchema,
});

export const RevertAuditEntryInputSchema = z.strictObject({
  auditId: IdSchema,
  idempotencyKey: IdempotencyKeySchema,
});

// "system": sincronizaciones del cron nocturno, sin usuario presente.
export const AuditActorTypeSchema = z.enum(["ui", "gemini_assistant", "mcp_client", "system"]);

export const AuditLogDtoSchema = z.object({
  id: IdSchema,
  actorType: AuditActorTypeSchema,
  actorLabel: z.string().nullable(),
  toolName: z.string().nullable(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  beforeJson: z.json().nullable(),
  afterJson: z.json().nullable(),
  idempotencyKey: z.string().nullable(),
  confirmedAt: DateTimeSchema.nullable(),
  revertedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});

export const PendingWriteStatusSchema = z.enum(["pending", "approved", "rejected"]);

export const PendingWriteActorTypeSchema = z.enum(["mcp_client", "gemini_assistant"]);

export const PendingWriteDtoSchema = z.object({
  id: IdSchema,
  actorType: PendingWriteActorTypeSchema,
  actorLabel: z.string(),
  toolName: z.string(),
  inputJson: z.record(z.string(), z.json()),
  summary: z.string(),
  status: PendingWriteStatusSchema,
  auditLogId: IdSchema.nullable(),
  createdAt: DateTimeSchema,
  decidedAt: DateTimeSchema.nullable(),
});

// Consultas de bitácora, propuestas y snapshots (API y herramientas MCP).
export const ListAuditLogsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  includeReverted: z.boolean().default(true),
});

export const ListPendingWritesQuerySchema = z.object({
  status: PendingWriteStatusSchema.optional(),
});

export const SnapshotsQuerySchema = z
  .object({
    from: DateOnlySchema.optional(),
    to: DateOnlySchema.optional(),
    limit: z.coerce.number().int().min(1).max(366).default(90),
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    message: "La fecha inicial no puede ser posterior a la final",
    path: ["from"],
  });

export type ListAuditLogsQuery = z.infer<typeof ListAuditLogsQuerySchema>;
export type ListPendingWritesQuery = z.infer<typeof ListPendingWritesQuerySchema>;
export type SnapshotsQuery = z.infer<typeof SnapshotsQuerySchema>;

// ---------- Análisis de variación (M4) ----------

// Mismo periodo que Inicio: 1S, 1M, MTD, 1A, YTD o custom con from y to.
export const AnalysisQuerySchema = OverviewQuerySchema;

export const AnalysisStatusSchema = z.enum(["ready", "sin_cuentas", "historial_insuficiente"]);

// Reparto de la fila de un nodo entre sus activos y su efectivo. Los efectos son null para el efectivo.
export const AttributionAssetSchema = z.object({
  label: z.string(),
  amount: DecimalSchema,
  quantityEffect: DecimalSchema.nullable(),
  priceEffect: DecimalSchema.nullable(),
});
export type AttributionAsset = z.infer<typeof AttributionAssetSchema>;

// Fila de un nodo del árbol. `amount` es su aporte propio (R + N); `subtreeAmount` incluye a sus hijos y solo informa.
export interface AttributionNodeDto {
  id: string;
  name: string;
  performance: string;
  transfers: string;
  amount: string;
  subtreeAmount: string;
  points: string | null;
  assets: AttributionAsset[] | null;
  assetsNote: string | null;
  children: AttributionNodeDto[];
}

export const AttributionNodeSchema: z.ZodType<AttributionNodeDto> = z.object({
  id: z.string(),
  name: z.string(),
  performance: DecimalSchema,
  transfers: DecimalSchema,
  amount: DecimalSchema,
  subtreeAmount: DecimalSchema,
  points: DecimalSchema.nullable(),
  assets: z.array(AttributionAssetSchema).nullable(),
  assetsNote: z.string().nullable(),
  children: z.lazy(() => z.array(AttributionNodeSchema)),
});

// Componente de la cascada y del texto: un nodo, el efecto cambiario, los flujos externos, o "otros".
export const AttributionComponentSchema = z.object({
  label: z.string(),
  amount: DecimalSchema,
  points: DecimalSchema.nullable(),
});
export type AttributionComponent = z.infer<typeof AttributionComponentSchema>;

export const PerformanceMetricsSchema = z.object({
  days: z.number().int().nonnegative(),
  absoluteChange: DecimalSchema,
  twrPct: DecimalSchema,
  maxDrawdownPct: DecimalSchema,
  currentDrawdownPct: DecimalSchema,
  cagrPct: DecimalSchema.nullable(),
  projection: z.object({
    basis: z.enum(["cagr", "twr_periodo"]),
    ratePct: DecimalSchema,
    projectedNetWorth: DecimalSchema,
  }),
  skippedDays: z.number().int().nonnegative(),
});
export type PerformanceMetricsDto = z.infer<typeof PerformanceMetricsSchema>;

export const AnalysisForecastSchema = z.object({
  trend: z.enum(["positiva", "estable", "negativa"]),
  monthlyChangePct: DecimalSchema.nullable(),
  projectedNetWorth: DecimalSchema,
});

export const AnalysisSeriesPointSchema = z.object({
  date: DateOnlySchema,
  grossBalance: DecimalSchema,
  netWorth: DecimalSchema,
  buyingPower: DecimalSchema,
});

export const AnalysisResponseSchema = z.object({
  period: z.object({
    key: PeriodKeySchema,
    start: DateOnlySchema,
    end: DateOnlySchema,
    // Foto de la que parte la variación y foto o día en que termina. Null si no hay historial suficiente.
    baseDate: DateOnlySchema.nullable(),
    endDate: DateOnlySchema.nullable(),
    // true si el final es hoy: los saldos y flujos de hoy se leen en vivo.
    live: z.boolean(),
  }),
  nativeCurrency: CurrencyCodeSchema,
  status: AnalysisStatusSchema,
  message: z.string().nullable(),
  startValue: DecimalSchema.nullable(),
  endValue: DecimalSchema.nullable(),
  change: DecimalSchema.nullable(),
  changePct: DecimalSchema.nullable(),
  text: z.string().nullable(),
  components: z.array(AttributionComponentSchema),
  attribution: z
    .object({
      nodes: z.array(AttributionNodeSchema),
      externalFlow: DecimalSchema,
      fxEffect: DecimalSchema,
      residual: DecimalSchema,
    })
    .nullable(),
  metrics: PerformanceMetricsSchema.nullable(),
  forecast: AnalysisForecastSchema.nullable(),
  series: z.array(AnalysisSeriesPointSchema),
});
export type AnalysisResponse = z.infer<typeof AnalysisResponseSchema>;
export type AnalysisQuery = z.infer<typeof AnalysisQuerySchema>;

// ---------- Módulos ----------

export const ModuleIdSchema = z.enum(["cuentas", "inicio", "analisis", "renta", "integraciones", "perfil", "asistente"]);
export type ModuleId = z.infer<typeof ModuleIdSchema>;

export interface ModuleManifest {
  id: ModuleId;
  name: string;
  // Variable de entorno que activa o apaga el módulo, p. ej. MODULE_RENTA.
  flagEnv: `MODULE_${Uppercase<ModuleId>}`;
  enabledByDefault: boolean;
  navItem?: { label: string; href: string };
}

// ---------- Tipos inferidos ----------

export type Theme = z.infer<typeof ThemeSchema>;
export type PeriodKey = z.infer<typeof PeriodKeySchema>;
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;
export type AccountKind = z.infer<typeof AccountKindSchema>;
export type CdtDetail = z.infer<typeof CdtDetailSchema>;
export type Account = z.infer<typeof AccountSchema>;
export type CreateAccountInput = z.infer<typeof CreateAccountInputSchema>;
export type UpdateAccountInput = z.infer<typeof UpdateAccountInputSchema>;
export type TransactionType = z.infer<typeof TransactionTypeSchema>;
export type Transaction = z.infer<typeof TransactionSchema>;
export type CreateTransactionInput = z.infer<typeof CreateTransactionInputSchema>;
export type FxRate = z.infer<typeof FxRateSchema>;
export type DailySnapshot = z.infer<typeof DailySnapshotSchema>;
export type UserSettings = z.infer<typeof UserSettingsSchema>;
export type UpdateUserSettingsInput = z.infer<typeof UpdateUserSettingsInputSchema>;
export type OverviewQuery = z.infer<typeof OverviewQuerySchema>;
export type ArchiveAccountInput = z.infer<typeof ArchiveAccountInputSchema>;
export type TransactionsQuery = z.infer<typeof TransactionsQuerySchema>;
export type NativeCurrency = z.infer<typeof NativeCurrencySchema>;
export type McpScope = z.infer<typeof McpScopeSchema>;
export type CreateMcpTokenInput = z.infer<typeof CreateMcpTokenInputSchema>;
export type McpTokenDto = z.infer<typeof McpTokenDtoSchema>;
export type UpdateTransactionInput = z.infer<typeof UpdateTransactionInputSchema>;
export type ListTransactionsFilter = z.infer<typeof ListTransactionsFilterSchema>;
export type UpsertAccountMcpInput = z.infer<typeof UpsertAccountMcpInputSchema>;
export type UpsertCdtMcpInput = z.infer<typeof UpsertCdtMcpInputSchema>;
export type UpdateManualBalanceInput = z.infer<typeof UpdateManualBalanceInputSchema>;
export type UpdateCardDebtInput = z.infer<typeof UpdateCardDebtInputSchema>;
export type RevertAuditEntryInput = z.infer<typeof RevertAuditEntryInputSchema>;
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;
export type AuditLogDto = z.infer<typeof AuditLogDtoSchema>;
export type PendingWriteStatus = z.infer<typeof PendingWriteStatusSchema>;
export type PendingWriteDto = z.infer<typeof PendingWriteDtoSchema>;

// ---------- OAuth del MCP (M3) ----------

// Aplicación conectada con OAuth. Lo ve el usuario en Perfil → Integraciones.
export const OAuthGrantDtoSchema = z.object({
  id: IdSchema,
  clientName: z.string(),
  scopes: z.array(McpScopeSchema).min(1),
  createdAt: DateTimeSchema,
  lastUsedAt: DateTimeSchema.nullable(),
  revokedAt: DateTimeSchema.nullable(),
});

export type OAuthGrantDto = z.infer<typeof OAuthGrantDtoSchema>;

// ---------- Integraciones de solo lectura (M3) ----------

export const IntegrationProviderSchema = z.enum(["binance", "ibkr"]);
export type IntegrationProvider = z.infer<typeof IntegrationProviderSchema>;

// Binance: solo claves con Enable Reading. Lino rechaza cualquier permiso de escritura.
export const SaveBinanceInputSchema = z.strictObject({
  apiKey: z.string().trim().min(16).max(256),
  apiSecret: z.string().trim().min(16).max(256),
  idempotencyKey: IdempotencyKeySchema,
});

// IBKR: token del Flex Web Service y Query ID. El vencimiento del token es opcional.
export const SaveIbkrInputSchema = z.strictObject({
  token: z.string().trim().min(8).max(256),
  queryId: z.string().trim().regex(/^\d{1,20}$/, "El Query ID son solo dígitos"),
  expiresAt: DateOnlySchema.nullish(),
  idempotencyKey: IdempotencyKeySchema,
});

export const DeleteIntegrationInputSchema = z.strictObject({ idempotencyKey: IdempotencyKeySchema });

// Renombrar un portafolio sincronizado (IBKR). El nombre queda fijo en las siguientes sincronizaciones.
export const RenameIntegrationAccountInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  idempotencyKey: IdempotencyKeySchema,
});

export const SyncIntegrationInputSchema = z.strictObject({
  provider: IntegrationProviderSchema,
  idempotencyKey: IdempotencyKeySchema,
});

// Estado de un proveedor para la UI y el MCP. Nunca incluye el payload ni las claves completas.
export const IntegrationStatusDtoSchema = z.object({
  provider: IntegrationProviderSchema,
  configured: z.boolean(),
  keyHint: z.string().nullable(),
  status: z.enum(["ok", "error"]).nullable(),
  lastSyncAt: DateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  expiresAt: DateOnlySchema.nullable(),
  // true si el token IBKR vence en 30 días o menos (también si ya venció).
  expiresSoon: z.boolean(),
});

export const HoldingDtoSchema = z.object({
  assetSymbol: z.string(),
  quantity: DecimalSchema,
  priceUsd: DecimalSchema.nullable(),
  valueUsd: DecimalSchema.nullable(),
  valueNative: DecimalSchema.nullable(),
  currency: z.string().nullable(),
  source: DataSourceSchema,
});

export const SyncResultDtoSchema = z.object({
  provider: IntegrationProviderSchema,
  accounts: z.number().int().nonnegative(),
  holdings: z.number().int().nonnegative(),
  archivedAccounts: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
  syncedAt: DateTimeSchema,
});

// Cuenta sincronizada que el usuario puede renombrar (portafolios de IBKR).
export const IntegrationAccountDtoSchema = z.object({
  id: IdSchema,
  externalRef: z.string().nullable(),
  name: z.string(),
  nameCustom: z.boolean(),
  currency: CurrencyCodeSchema,
  ownBalance: DecimalSchema,
});

export type IntegrationStatusDto = z.infer<typeof IntegrationStatusDtoSchema>;
export type HoldingDto = z.infer<typeof HoldingDtoSchema>;
export type SyncResultDto = z.infer<typeof SyncResultDtoSchema>;
export type SaveBinanceInput = z.infer<typeof SaveBinanceInputSchema>;
export type SaveIbkrInput = z.infer<typeof SaveIbkrInputSchema>;
export type SyncIntegrationInput = z.infer<typeof SyncIntegrationInputSchema>;
export type RenameIntegrationAccountInput = z.infer<typeof RenameIntegrationAccountInputSchema>;
export type IntegrationAccountDto = z.infer<typeof IntegrationAccountDtoSchema>;

// ---------- Asistente con Gemini (M5) ----------

// Título de una conversación nueva. El primer mensaje del usuario lo reemplaza.
export const ASSISTANT_DEFAULT_TITLE = "Nueva conversación";

export const CreateAssistantThreadInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
});

export const SendAssistantMessageInputSchema = z.strictObject({
  content: z.string().trim().min(1, "Escribe un mensaje").max(4000, "El mensaje es demasiado largo"),
});

export const AssistantThreadDtoSchema = z.object({
  id: IdSchema,
  title: z.string(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});

// ok: lectura. applied, pending_confirmation y rejected: resultado de una escritura. error: la herramienta falló.
export const AssistantToolStatusSchema = z.enum(["ok", "applied", "pending_confirmation", "rejected", "error"]);

export const AssistantToolEventSchema = z.object({
  name: z.string(),
  status: AssistantToolStatusSchema,
  summary: z.string().optional(),
  proposalId: IdSchema.optional(),
});

export const AssistantMessageDtoSchema = z.object({
  id: IdSchema,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  toolCalls: z.array(AssistantToolEventSchema).nullable(),
  createdAt: DateTimeSchema,
});

export const AssistantThreadDetailDtoSchema = z.object({
  thread: AssistantThreadDtoSchema,
  messages: z.array(AssistantMessageDtoSchema),
});

// Eventos del stream SSE de POST /api/assistant/threads/[id]/messages.
export const AssistantDeltaEventSchema = z.object({ text: z.string() });
export const AssistantDoneEventSchema = z.object({ message: AssistantMessageDtoSchema });
export const AssistantErrorEventSchema = z.object({ message: z.string() });

export type CreateAssistantThreadInput = z.infer<typeof CreateAssistantThreadInputSchema>;
export type SendAssistantMessageInput = z.infer<typeof SendAssistantMessageInputSchema>;
export type AssistantThreadDto = z.infer<typeof AssistantThreadDtoSchema>;
export type AssistantToolStatus = z.infer<typeof AssistantToolStatusSchema>;
export type AssistantToolEvent = z.infer<typeof AssistantToolEventSchema>;
export type AssistantMessageDto = z.infer<typeof AssistantMessageDtoSchema>;
export type AssistantThreadDetailDto = z.infer<typeof AssistantThreadDetailDtoSchema>;

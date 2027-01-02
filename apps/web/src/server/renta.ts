import { createHash } from "node:crypto";
import { and, count, desc, eq, gte, inArray, lt, lte } from "drizzle-orm";
import {
  type AccountKind,
  type AnswerTaxPendingInput,
  type ClassifyTransactionInput,
  type CurrencyCode,
  CurrencyCodeSchema,
  type Exogena,
  type Form210Draft,
  RENTA_DISCLAIMER,
  type RentaDraftResponse,
  TAX_YEARS,
  TaxCategorySchema,
  type TaxMovement,
  type TaxObligation,
  type TaxPendingItem,
  TaxPendingKindSchema,
  type TaxPendingStatus,
  type TransactionType,
  type Transaction,
} from "@lino/contracts";
import {
  bogotaDate,
  buildExogenaPropia,
  buildForm210Draft,
  buildWealthLines,
  computeObligationMetrics,
  computeTaxObligation,
  dec,
  detectTaxPendings,
  div,
  MONEY_SCALE,
  mul,
  type PendingCandidate,
  RATE_SCALE,
  round,
  sub,
  type TaxAccount,
  type TaxTransaction,
  type TaxYearParams,
  toFixed,
  type WealthPosition,
} from "@lino/core";
import {
  accounts,
  dailyAccountSnapshots,
  type Db,
  type DbTransaction,
  fxRates,
  pendingItems,
  taxYears,
  transactions,
  withUserContext,
} from "@lino/db";
import { type AuditActor, idempotentWrite, recordAuditFact, type WriteResult } from "./audit";
import { ACCOUNT_ORDER } from "./accounts";
import { ApiError } from "./errors";
import { updateTransaction } from "./transactions";

// Módulo Renta (M6): borrador 210, exógena propia y pendientes. Todo filtra por userId además de RLS.

const MS_PER_DAY = 86_400_000;
const MODULE = "renta";
const SYSTEM_ACTOR: AuditActor = { actorType: "system", actorLabel: "Renta" };

type AccountRow = typeof accounts.$inferSelect;
type PendingRow = typeof pendingItems.$inferSelect;

// Inicio y fin (exclusivo) de un año civil de Bogotá, en instantes.
function yearBounds(year: number): { start: Date; end: Date } {
  return {
    start: new Date(Date.parse(`${year}-01-01T00:00:00-05:00`)),
    end: new Date(Date.parse(`${year + 1}-01-01T00:00:00-05:00`)),
  };
}

// Fin exclusivo del día civil de Bogotá. Sirve para saber si una cuenta existía ese día.
function endOfDay(day: string): number {
  return Date.parse(`${day}T00:00:00-05:00`) + MS_PER_DAY;
}

export async function loadTaxYear(tx: DbTransaction, year: number): Promise<TaxYearParams> {
  const [row] = await tx.select().from(taxYears).where(eq(taxYears.year, year)).limit(1);
  if (!row) throw new ApiError(404, "Año gravable no disponible");
  return {
    year: row.year,
    uvtCop: row.uvtCop,
    wealthThresholdUvt: row.wealthThresholdUvt,
    incomeThresholdUvt: row.incomeThresholdUvt,
    cardThresholdUvt: row.cardThresholdUvt,
    purchasesThresholdUvt: row.purchasesThresholdUvt,
    depositsThresholdUvt: row.depositsThresholdUvt,
    exemptDeductionsCapUvt: row.exemptDeductionsCapUvt,
    exemptDeductionsCapPct: row.exemptDeductionsCapPct,
    occasionalGainRate: row.occasionalGainRate,
    resolutionRef: row.resolutionRef,
  };
}

// TRM a COP de una moneda en un día, con la última tasa disponible hasta esa fecha.
// Solo mira pares directos con COP (o su inverso). Sin tasa, devuelve null.
async function rateToCop(
  tx: DbTransaction,
  currency: CurrencyCode,
  day: string,
): Promise<{ rate: string; date: string } | null> {
  if (currency === "COP") return { rate: "1", date: day };

  const [direct] = await tx
    .select({ date: fxRates.date, rate: fxRates.rate })
    .from(fxRates)
    .where(and(eq(fxRates.baseCurrency, currency), eq(fxRates.quoteCurrency, "COP"), lte(fxRates.date, day)))
    .orderBy(desc(fxRates.date))
    .limit(1);
  if (direct) return { rate: direct.rate, date: direct.date };

  const [inverse] = await tx
    .select({ date: fxRates.date, rate: fxRates.rate })
    .from(fxRates)
    .where(and(eq(fxRates.baseCurrency, "COP"), eq(fxRates.quoteCurrency, currency), lte(fxRates.date, day)))
    .orderBy(desc(fxRates.date))
    .limit(1);
  if (inverse) return { rate: toFixed(div(dec("1"), dec(inverse.rate), RATE_SCALE), RATE_SCALE), date: inverse.date };

  return null;
}

function toTaxAccount(row: AccountRow): TaxAccount {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as AccountKind,
    currency: CurrencyCodeSchema.parse(row.currency),
    isLiability: row.isLiability,
  };
}

// Patrimonio de las cuentas en una fecha. Con año cerrado usa la foto nocturna más reciente hasta esa fecha.
// Con año abierto (`live`) usa los saldos actuales de las cuentas activas.
async function wealthAt(
  tx: DbTransaction,
  userId: string,
  rows: readonly AccountRow[],
  day: string,
  today: string,
  live: boolean,
): Promise<{ positions: WealthPosition[]; gaps: string[] }> {
  const positions: WealthPosition[] = [];
  const gaps: string[] = [];

  const position = async (
    row: AccountRow,
    balanceLocal: string,
    valuationDay: string,
    snapshotDate: string | null,
  ): Promise<WealthPosition> => {
    const rate = await rateToCop(tx, CurrencyCodeSchema.parse(row.currency), valuationDay);
    return {
      accountId: row.id,
      name: row.name,
      kind: row.kind as AccountKind,
      currency: CurrencyCodeSchema.parse(row.currency),
      isLiability: row.isLiability,
      balanceLocal,
      rateToCop: rate?.rate ?? null,
      rateDate: rate?.date ?? null,
      snapshotDate,
    };
  };

  if (live) {
    for (const row of rows) {
      if (row.archivedAt) continue;
      const balance = row.isLiability ? (row.currentDebt ?? "0") : row.ownBalance;
      positions.push(await position(row, balance, today, null));
    }
    return { positions, gaps };
  }

  const snapshots = await tx
    .selectDistinctOn([dailyAccountSnapshots.accountId], {
      accountId: dailyAccountSnapshots.accountId,
      date: dailyAccountSnapshots.date,
      ownBalanceLocal: dailyAccountSnapshots.ownBalanceLocal,
    })
    .from(dailyAccountSnapshots)
    .where(and(eq(dailyAccountSnapshots.userId, userId), lte(dailyAccountSnapshots.date, day)))
    .orderBy(dailyAccountSnapshots.accountId, desc(dailyAccountSnapshots.date));
  const latest = new Map(snapshots.map((snapshot) => [snapshot.accountId, snapshot]));

  for (const row of rows) {
    // Una cuenta archivada antes del día no tiene saldo que reportar, y tampoco es un hueco.
    if (row.archivedAt && row.archivedAt.getTime() < endOfDay(day)) continue;
    const snapshot = latest.get(row.id);
    if (!snapshot) {
      if (row.createdAt.getTime() < endOfDay(day)) gaps.push(row.name);
      continue;
    }
    // La foto guarda los pasivos con signo negativo. Aquí la deuda va en positivo.
    const balance = row.isLiability ? toFixed(sub(dec("0"), dec(snapshot.ownBalanceLocal)), MONEY_SCALE) : snapshot.ownBalanceLocal;
    positions.push(await position(row, balance, day, snapshot.date));
  }

  return { positions, gaps };
}

interface YearMovements {
  taxTransactions: TaxTransaction[];
  movements: TaxMovement[];
}

// Movimientos del año con su valor en COP. Una moneda extranjera usa la TRM guardada en el movimiento, o la del día.
async function loadYearMovements(
  tx: DbTransaction,
  userId: string,
  year: number,
  accountRows: readonly AccountRow[],
): Promise<YearMovements> {
  const { start, end } = yearBounds(year);
  const rows = await tx
    .select()
    .from(transactions)
    .where(and(eq(transactions.userId, userId), gte(transactions.occurredAt, start), lt(transactions.occurredAt, end)))
    .orderBy(transactions.occurredAt);

  const nameOf = new Map(accountRows.map((row) => [row.id, row.name]));
  const rateCache = new Map<string, { rate: string; date: string } | null>();
  const taxTransactions: TaxTransaction[] = [];
  const movements: TaxMovement[] = [];

  for (const row of rows) {
    const day = bogotaDate(row.occurredAt.toISOString());
    const currency = CurrencyCodeSchema.parse(row.currency);

    let amountCop: string | null;
    if (currency === "COP") {
      amountCop = toFixed(round(dec(row.amount), MONEY_SCALE), MONEY_SCALE);
    } else if (row.fxRateToNative) {
      amountCop = toFixed(round(mul(dec(row.amount), dec(row.fxRateToNative)), MONEY_SCALE), MONEY_SCALE);
    } else {
      const key = `${currency}|${day}`;
      if (!rateCache.has(key)) rateCache.set(key, await rateToCop(tx, currency, day));
      const rate = rateCache.get(key);
      amountCop = rate ? toFixed(round(mul(dec(row.amount), dec(rate.rate)), MONEY_SCALE), MONEY_SCALE) : null;
    }

    const parsedCategory = TaxCategorySchema.safeParse(row.taxCategory);
    const taxCategory = parsedCategory.success ? parsedCategory.data : null;
    const type = row.type as TransactionType;

    taxTransactions.push({
      id: row.id,
      type,
      amount: row.amount,
      currency,
      amountCop,
      date: day,
      description: row.description,
      counterparty: row.counterparty,
      taxCategory,
      fromAccountId: row.fromAccountId,
      toAccountId: row.toAccountId,
    });

    movements.push({
      id: row.id,
      date: day,
      type,
      amount: row.amount,
      currency,
      amountCop,
      description: row.description,
      counterparty: row.counterparty,
      taxCategory,
      fromAccountId: row.fromAccountId,
      fromAccountName: row.fromAccountId ? (nameOf.get(row.fromAccountId) ?? null) : null,
      toAccountId: row.toAccountId,
      toAccountName: row.toAccountId ? (nameOf.get(row.toAccountId) ?? null) : null,
    });
  }

  return { taxTransactions, movements };
}

export interface RentaContext {
  year: number;
  taxYear: TaxYearParams;
  inProgress: boolean;
  draft: Form210Draft;
  obligation: TaxObligation;
  exogena: Exogena;
  movements: TaxMovement[];
  candidates: PendingCandidate[];
}

// Arma el borrador completo del año a partir de los datos del usuario. No escribe nada.
export async function buildRentaContext(
  tx: DbTransaction,
  userId: string,
  year: number,
  now: string,
): Promise<RentaContext> {
  const taxYear = await loadTaxYear(tx, year);
  const today = bogotaDate(now);
  const yearEnd = `${year}-12-31`;
  const inProgress = today <= yearEnd;

  const accountRows = await tx.select().from(accounts).where(eq(accounts.userId, userId)).orderBy(...ACCOUNT_ORDER);
  const wealth = await wealthAt(tx, userId, accountRows, yearEnd, today, inProgress);
  const previous = await wealthAt(tx, userId, accountRows, `${year - 1}-12-31`, today, false);
  const { taxTransactions, movements } = await loadYearMovements(tx, userId, year, accountRows);

  const draft = buildForm210Draft({
    year,
    taxYear,
    inProgress,
    wealth: wealth.positions,
    wealthGaps: wealth.gaps,
    previousWealth: previous.positions.length > 0 ? previous.positions : null,
    transactions: taxTransactions,
  });

  const grossWealthCop = draft.lines.find((line) => line.code === "PAT-01")?.amountCop ?? "0";
  const taxAccounts = accountRows.map(toTaxAccount);
  const obligation = computeTaxObligation(
    computeObligationMetrics(grossWealthCop, taxTransactions, taxAccounts),
    taxYear,
  );

  const candidates = detectTaxPendings({
    year,
    uvtCop: taxYear.uvtCop,
    transactions: taxTransactions,
    accounts: taxAccounts,
    wealth: wealth.positions,
    unexplainedCop: draft.patrimonialComparison?.unexplainedCop ?? null,
  });

  return {
    year,
    taxYear,
    inProgress,
    draft,
    obligation,
    exogena: { rows: buildExogenaPropia(taxTransactions, taxAccounts), wealth: buildWealthLines(wealth.positions) },
    movements,
    candidates,
  };
}

function toPendingItem(row: PendingRow): TaxPendingItem {
  return {
    id: row.id,
    taxYear: row.taxYear,
    kind: TaxPendingKindSchema.parse(row.kind),
    entityType: row.entityType,
    entityId: row.entityId,
    ruleKey: row.ruleKey,
    question: row.question,
    answer: row.answer,
    status: row.status as TaxPendingStatus,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}

// Inserta los pendientes nuevos, resuelve los que ya no cumplen su regla y respeta los resueltos o descartados.
// Si algo cambia, deja una entrada en la bitácora.
export async function syncTaxPendings(
  tx: DbTransaction,
  userId: string,
  year: number,
  candidates: readonly PendingCandidate[],
): Promise<{ opened: number; resolved: number }> {
  const openRows = await tx
    .select({ id: pendingItems.id, ruleKey: pendingItems.ruleKey })
    .from(pendingItems)
    .where(
      and(
        eq(pendingItems.userId, userId),
        eq(pendingItems.module, MODULE),
        eq(pendingItems.taxYear, year),
        eq(pendingItems.status, "open"),
      ),
    );

  let opened = 0;
  for (const candidate of candidates) {
    const inserted = await tx
      .insert(pendingItems)
      .values({
        userId,
        module: MODULE,
        taxYear: candidate.taxYear,
        kind: candidate.kind,
        entityType: candidate.entityType,
        entityId: candidate.entityId,
        ruleKey: candidate.ruleKey,
        question: candidate.question,
      })
      .onConflictDoNothing({ target: [pendingItems.userId, pendingItems.ruleKey] })
      .returning({ id: pendingItems.id });
    opened += inserted.length;
  }

  const wanted = new Set(candidates.map((candidate) => candidate.ruleKey));
  const stale = openRows.filter((row) => !wanted.has(row.ruleKey)).map((row) => row.id);
  if (stale.length > 0) {
    await tx
      .update(pendingItems)
      .set({ status: "resolved", resolvedAt: new Date() })
      .where(and(eq(pendingItems.userId, userId), inArray(pendingItems.id, stale)));
  }

  if (opened > 0 || stale.length > 0) {
    await recordAuditFact(tx, {
      userId,
      actor: SYSTEM_ACTOR,
      toolName: "renta.sync_pendings",
      entityType: "pending_item",
      entityId: null,
      after: { year, opened, resolved: stale.length },
    });
  }

  return { opened, resolved: stale.length };
}

export interface PendingFilter {
  year?: number;
  status: TaxPendingStatus | "all";
}

export async function listTaxPendings(
  tx: DbTransaction,
  userId: string,
  filter: PendingFilter,
): Promise<TaxPendingItem[]> {
  const rows = await tx
    .select()
    .from(pendingItems)
    .where(
      and(
        eq(pendingItems.userId, userId),
        eq(pendingItems.module, MODULE),
        filter.year !== undefined ? eq(pendingItems.taxYear, filter.year) : undefined,
        filter.status === "all" ? undefined : eq(pendingItems.status, filter.status),
      ),
    )
    .orderBy(desc(pendingItems.createdAt));
  return rows.map(toPendingItem);
}

// Cuántos pendientes de Renta siguen abiertos, en todos los años. Alimenta el badge de la barra superior.
export async function countOpenTaxPendings(tx: DbTransaction, userId: string): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(pendingItems)
    .where(and(eq(pendingItems.userId, userId), eq(pendingItems.module, MODULE), eq(pendingItems.status, "open")));
  return Number(row?.total ?? 0);
}

// Borrador de un año. Con `sync`, también sincroniza los pendientes antes de leerlos.
export async function readRentaDraft(
  tx: DbTransaction,
  userId: string,
  year: number,
  now: string,
  options: { sync: boolean },
): Promise<RentaDraftResponse> {
  const context = await buildRentaContext(tx, userId, year, now);
  if (options.sync) await syncTaxPendings(tx, userId, year, context.candidates);

  const items = await listTaxPendings(tx, userId, { year, status: "open" });
  return {
    year,
    resolutionRef: context.taxYear.resolutionRef,
    uvtCop: context.taxYear.uvtCop,
    nativeCurrency: "COP",
    inProgress: context.inProgress,
    disclaimer: RENTA_DISCLAIMER,
    obligation: context.obligation,
    draft: context.draft,
    exogena: context.exogena,
    movements: context.movements,
    pendings: { openCount: await countOpenTaxPendings(tx, userId), items },
  };
}

// Ruta de la API: sincroniza y devuelve el borrador completo. Una sola transacción con RLS.
export function getRentaDraft(db: Db, userId: string, year: number, now: string): Promise<RentaDraftResponse> {
  return withUserContext(db, userId, (tx) => readRentaDraft(tx, userId, year, now, { sync: true }));
}

// Vuelve a calcular y sincronizar los pendientes de un año. Tras cambiar un movimiento, cierra lo que ya no aplica.
export async function refreshTaxPendings(tx: DbTransaction, userId: string, year: number, now: string): Promise<void> {
  const [configured] = await tx.select({ year: taxYears.year }).from(taxYears).where(eq(taxYears.year, year)).limit(1);
  if (!configured) return;
  const context = await buildRentaContext(tx, userId, year, now);
  await syncTaxPendings(tx, userId, year, context.candidates);
}

// Clave derivada para la escritura del movimiento dentro de una respuesta. Así no choca con la clave de la respuesta.
function derivedKey(idempotencyKey: string): string {
  return createHash("sha256").update(`${idempotencyKey}:transaccion`).digest("hex");
}

// Responde o descarta un pendiente. Al resolver, puede cambiar el movimiento asociado (contraparte, descripción o categoría).
export async function answerTaxPending(
  tx: DbTransaction,
  userId: string,
  pendingId: string,
  input: AnswerTaxPendingInput,
  actor: AuditActor,
): Promise<WriteResult<TaxPendingItem>> {
  const outcome = await idempotentWrite(
    tx,
    { ...actor, userId, toolName: "renta.pending.answer", entityType: "pending_item", idempotencyKey: input.idempotencyKey },
    async () => {
      const [row] = await tx
        .select()
        .from(pendingItems)
        .where(and(eq(pendingItems.id, pendingId), eq(pendingItems.userId, userId), eq(pendingItems.module, MODULE)))
        .limit(1);
      if (!row) throw new ApiError(404, "Pendiente no encontrado");
      if (row.status !== "open") throw new ApiError(409, "Este pendiente ya está resuelto o descartado");

      const patch = input.transaction ?? {};
      const changes = Object.entries(patch).filter(([, value]) => value !== undefined);
      if (changes.length > 0) {
        if (row.entityType !== "transaction") throw new ApiError(422, "Este pendiente no se refiere a un movimiento");
        await updateTransaction(tx, userId, row.entityId, {
          id: row.entityId,
          idempotencyKey: derivedKey(input.idempotencyKey),
          ...Object.fromEntries(changes),
        });
      }

      const resolved = input.action === "dismiss" ? "dismissed" : "resolved";
      const [updated] = await tx
        .update(pendingItems)
        .set({ status: resolved, answer: input.answer ?? null, resolvedAt: new Date() })
        .where(and(eq(pendingItems.id, pendingId), eq(pendingItems.userId, userId)))
        .returning();
      if (!updated) throw new Error("La actualización del pendiente no devolvió filas");

      return {
        result: toPendingItem(updated),
        entityId: pendingId,
        before: { status: row.status, answer: row.answer },
      };
    },
  );

  await tx
    .update(pendingItems)
    .set({ resolutionAuditId: outcome.auditLogId })
    .where(and(eq(pendingItems.id, pendingId), eq(pendingItems.userId, userId)));

  return outcome;
}

// Clasifica un movimiento para Renta. Reusa la edición de movimientos, así queda en la bitácora y es reversible.
export async function classifyTransaction(
  tx: DbTransaction,
  userId: string,
  transactionId: string,
  input: ClassifyTransactionInput,
  now: string,
): Promise<WriteResult<Transaction>> {
  const result = await updateTransaction(tx, userId, transactionId, {
    id: transactionId,
    idempotencyKey: input.idempotencyKey,
    taxCategory: input.taxCategory,
    ...(input.counterparty !== undefined ? { counterparty: input.counterparty } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
  });

  const [row] = await tx
    .select({ occurredAt: transactions.occurredAt })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .limit(1);
  if (row) await refreshTaxPendings(tx, userId, Number(bogotaDate(row.occurredAt.toISOString()).slice(0, 4)), now);

  return result;
}


// Año por defecto de la pantalla: el año civil de Bogotá, acotado a los años con datos.
export function defaultTaxYear(now: string): number {
  const current = Number(bogotaDate(now).slice(0, 4));
  const years: readonly number[] = TAX_YEARS;
  return Math.min(Math.max(current, years[0] ?? current), years[years.length - 1] ?? current);
}

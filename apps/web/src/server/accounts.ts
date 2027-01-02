import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type Account,
  type AccountKind,
  type CdtDetail,
  type CreateAccountInput,
  type CurrencyCode,
  type ReorderAccountsInput,
  type UpdateAccountInput,
  type UpdateCardDebtInput,
  type UpdateManualBalanceInput,
  type UpsertAccountMcpInput,
  type UpsertCdtMcpInput,
} from "@lino/contracts";
import {
  type AccountRecord,
  type AccountTreeNode,
  buildAccountTree,
  cmp,
  creditAmounts,
  creditNativeAmounts,
  dec,
  type FxRateLookup,
  isCreditKind,
  isZero,
  MONEY_SCALE,
  preorder,
  sumCreditTotals,
  toFixed,
  wouldCreateCycle,
} from "@lino/core";
import { accounts, cdts, type DbTransaction } from "@lino/db";
import type { AccountTreeNodeDto, AccountsResponse, CreditProductDto } from "@/lib/dto";
import { type AuditActor, idempotentWrite, type WriteOutcome, type WriteResult } from "./audit";
import { accrualTerms, todayInBogota } from "./accrual";
import { ApiError } from "./errors";

type AccountRow = typeof accounts.$inferSelect;
type CdtRow = typeof cdts.$inferSelect;

// Pasivos: su saldo es la deuda y resta en el neto. Su cupo suma al poder de compra.
const LIABILITY_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(["credit_card", "loan"]);

// Orden de presentación de cuentas: posición entre hermanas, luego creación y, al final, id.
// Toda lista de cuentas que ve la persona usuaria debe usar este orden.
export const ACCOUNT_ORDER = [asc(accounts.sortOrder), asc(accounts.createdAt), asc(accounts.id)] as const;

// Estado previo completo de una cuenta y de su detalle CDT. Solo tiene campos mutables
// (sin id, usuario ni fecha de creación), así que restaurarlo deja la fila como estaba.
export interface AccountSnapshot {
  account: {
    parentId: string | null;
    name: string;
    kind: string;
    institution: string | null;
    currency: string;
    ownBalance: string;
    syncSource: string;
    externalRef: string | null;
    creditLimit: string | null;
    currentDebt: string | null;
    cardType: string | null;
    billingDay: number | null;
    dueDay: number | null;
    isLiability: boolean;
    archivedAt: string | null;
    // Campos de la migración 0010. Las auditorías anteriores no los traen: se leen como null (sin tasa ni fecha).
    annualRateEa?: string | null;
    lastAccruedOn?: string | null;
  };
  cdt: {
    principal: string;
    annualRateEa: string;
    termDays: number;
    startDate: string;
    maturityDate: string;
    withholdingTaxRate: string;
    status: string;
  } | null;
}

// Nombre del proveedor para los mensajes. Las cuentas sincronizadas no se editan a mano.
const SYNC_LABELS: Record<string, string> = { binance: "Binance", ibkr: "Interactive Brokers" };

// Las cuentas de Binance e IBKR las escribe la sincronización. Una edición manual se perdería
// en la siguiente, así que Lino la rechaza en vez de aceptarla en silencio.
export function assertManualAccount(row: Pick<AccountRow, "syncSource">): void {
  if (row.syncSource === "manual") return;
  const label = SYNC_LABELS[row.syncSource] ?? row.syncSource;
  throw new ApiError(
    409,
    `Esta cuenta se sincroniza con ${label}. Sus datos los actualiza la sincronización y no se editan a mano.`,
  );
}

export function toMoney(value: string): string {
  return toFixed(dec(value), MONEY_SCALE);
}

// Tasas E.A. con 6 decimales, como la columna numeric(10, 6).
export function toRate(value: string): string {
  return toFixed(dec(value), 6);
}

function toCdtDto(row: CdtRow): CdtDetail {
  return {
    principal: row.principal,
    annualRateEa: row.annualRateEa,
    termDays: row.termDays,
    startDate: row.startDate,
    maturityDate: row.maturityDate,
    withholdingTaxRate: row.withholdingTaxRate,
    status: row.status as CdtDetail["status"],
  };
}

function toAccountDto(row: AccountRow, cdt: CdtRow | undefined): Account {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as AccountKind,
    parentId: row.parentId,
    institution: row.institution,
    currency: row.currency as CurrencyCode,
    isLiability: row.isLiability,
    ownBalance: row.ownBalance,
    currentDebt: row.currentDebt,
    creditLimit: row.creditLimit,
    cardType: row.cardType,
    billingDay: row.billingDay,
    dueDay: row.dueDay,
    source: row.syncSource as Account["source"],
    externalRef: row.externalRef,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    annualRateEa: row.annualRateEa,
    cdt: cdt ? toCdtDto(cdt) : null,
  };
}

function toRecord(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    kind: row.kind as AccountKind,
    currency: row.currency as CurrencyCode,
    ownBalance: row.ownBalance,
    isLiability: row.isLiability,
    creditLimit: row.creditLimit,
    currentDebt: row.currentDebt,
  };
}

function toSnapshot(row: AccountRow, cdt: CdtRow | undefined): AccountSnapshot {
  return {
    account: {
      parentId: row.parentId,
      name: row.name,
      kind: row.kind,
      institution: row.institution,
      currency: row.currency,
      ownBalance: row.ownBalance,
      syncSource: row.syncSource,
      externalRef: row.externalRef,
      creditLimit: row.creditLimit,
      currentDebt: row.currentDebt,
      cardType: row.cardType,
      billingDay: row.billingDay,
      dueDay: row.dueDay,
      isLiability: row.isLiability,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      annualRateEa: row.annualRateEa,
      lastAccruedOn: row.lastAccruedOn,
    },
    cdt: cdt
      ? {
          principal: cdt.principal,
          annualRateEa: cdt.annualRateEa,
          termDays: cdt.termDays,
          startDate: cdt.startDate,
          maturityDate: cdt.maturityDate,
          withholdingTaxRate: cdt.withholdingTaxRate,
          status: cdt.status,
        }
      : null,
  };
}

export interface ActiveAccounts {
  rows: AccountRow[];
  cdtById: Map<string, CdtRow>;
}

// Cuentas no archivadas de un usuario. Filtra por usuario además de RLS: no depende de que el rol esté sujeto a RLS.
export async function listActiveAccounts(tx: DbTransaction, userId: string): Promise<ActiveAccounts> {
  const rows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, userId), isNull(accounts.archivedAt)))
    .orderBy(...ACCOUNT_ORDER);
  const cdtRows = await tx.select().from(cdts).where(eq(cdts.userId, userId));
  return { rows, cdtById: new Map(cdtRows.map((cdt) => [cdt.accountId, cdt])) };
}

// Árbol con totales sin doble conteo (ver buildAccountTree) y lista plana para formularios.
export function buildAccountsResponse(
  active: ActiveAccounts,
  rates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
): AccountsResponse {
  const dtoById = new Map<string, Account>();
  for (const row of active.rows) {
    dtoById.set(row.id, toAccountDto(row, active.cdtById.get(row.id)));
  }

  const tree = buildAccountTree(active.rows.map(toRecord), rates, nativeCurrency);

  const attach = (node: AccountTreeNode): AccountTreeNodeDto => {
    const dto = dtoById.get(node.id);
    if (!dto) throw new Error(`Falta el registro de la cuenta ${node.id}`);
    return {
      ...dto,
      ownBalanceNative: node.ownBalanceNative,
      subtreeBalanceNative: node.subtreeBalanceNative,
      children: node.children.map(attach),
    };
  };

  // Productos de crédito en orden de árbol (preorden). Sus importes se convierten con las mismas tasas del árbol.
  const products: CreditProductDto[] = preorder(tree.roots)
    .filter((node) => isCreditKind(node.kind))
    .map((node) => {
      const dto = dtoById.get(node.id);
      if (!dto) throw new Error(`Falta el registro de la cuenta ${node.id}`);
      const amounts = creditAmounts({ creditLimit: node.creditLimit, currentDebt: node.currentDebt });
      return {
        id: dto.id,
        name: dto.name,
        kind: node.kind as CreditProductDto["kind"],
        institution: dto.institution,
        cardType: dto.cardType,
        parentId: dto.parentId,
        currency: dto.currency,
        creditLimit: amounts.creditLimit,
        currentDebt: amounts.currentDebt,
        available: amounts.available,
        ...creditNativeAmounts(amounts, node.currency, nativeCurrency, rates),
      };
    });

  return {
    nativeCurrency,
    summary: tree.summary,
    roots: tree.roots.map(attach),
    accounts: [...dtoById.values()],
    credits: { products, totals: sumCreditTotals(products) },
  };
}

async function findRow(tx: DbTransaction, id: string): Promise<AccountRow | undefined> {
  const [row] = await tx.select().from(accounts).where(eq(accounts.id, id)).limit(1);
  return row;
}

// Solo para escrituras: bloquea la fila hasta el fin de la transacción, así el snapshot previo y la
// escritura ven el mismo saldo aunque el job de rendimientos corra a la vez.
async function findActiveRow(tx: DbTransaction, id: string): Promise<AccountRow> {
  const [row] = await tx.select().from(accounts).where(eq(accounts.id, id)).limit(1).for("update");
  if (!row || row.archivedAt) throw new ApiError(404, "Cuenta no encontrada");
  return row;
}

export async function loadAccountDto(tx: DbTransaction, id: string): Promise<Account> {
  const row = await findRow(tx, id);
  if (!row) throw new ApiError(404, "Cuenta no encontrada");
  const [cdt] = await tx.select().from(cdts).where(eq(cdts.accountId, id)).limit(1);
  return toAccountDto(row, cdt);
}

// Estado completo de la cuenta y de su CDT, tal como está ahora. Sirve de "antes" en la bitácora.
export async function snapshotAccount(tx: DbTransaction, id: string): Promise<AccountSnapshot> {
  const row = await findRow(tx, id);
  if (!row) throw new ApiError(404, "Cuenta no encontrada");
  const [cdt] = await tx.select().from(cdts).where(eq(cdts.accountId, id)).limit(1);
  return toSnapshot(row, cdt);
}

// Devuelve la cuenta y su CDT al estado del snapshot. Lo usa la reversión atómica.
export async function restoreAccountSnapshot(
  tx: DbTransaction,
  userId: string,
  accountId: string,
  snapshot: AccountSnapshot,
): Promise<void> {
  const restored = await tx
    .update(accounts)
    .set({
      ...snapshot.account,
      annualRateEa: snapshot.account.annualRateEa ?? null,
      lastAccruedOn: snapshot.account.lastAccruedOn ?? null,
      archivedAt: snapshot.account.archivedAt ? new Date(snapshot.account.archivedAt) : null,
      updatedAt: new Date(),
    })
    .where(eq(accounts.id, accountId))
    .returning({ id: accounts.id });
  if (restored.length === 0) throw new ApiError(409, "La cuenta ya no existe");

  if (snapshot.cdt) {
    await tx
      .insert(cdts)
      .values({ accountId, userId, ...snapshot.cdt })
      .onConflictDoUpdate({ target: cdts.accountId, set: snapshot.cdt });
  } else {
    await tx.delete(cdts).where(eq(cdts.accountId, accountId));
  }
}

async function createAccountRecord(
  tx: DbTransaction,
  userId: string,
  input: CreateAccountInput,
): Promise<WriteOutcome<Account>> {
  const liability = LIABILITY_KINDS.has(input.kind);
  if (input.isLiability !== undefined && input.isLiability !== liability) {
    throw new ApiError(422, "El tipo de cuenta define si es un pasivo");
  }
  if (liability && input.ownBalance !== undefined) {
    throw new ApiError(422, "En un pasivo se registra la deuda actual, no el saldo");
  }
  if (!liability && input.currentDebt !== undefined) {
    throw new ApiError(422, "Solo los pasivos tienen deuda actual");
  }
  if (input.kind !== "credit_card" && (input.creditLimit ?? input.cardType ?? input.billingDay ?? input.dueDay) != null) {
    throw new ApiError(422, "Cupo, tipo y fechas de corte solo aplican a tarjetas de crédito");
  }
  if (input.kind === "cdt" && !input.cdt) throw new ApiError(422, "Un CDT requiere su detalle");
  if (input.kind !== "cdt" && input.cdt) throw new ApiError(422, "Solo un CDT lleva detalle de CDT");
  if (input.kind !== "cajita" && input.annualRateEa != null) throw new ApiError(422, "Solo una cajita lleva tasa E.A. propia");

  if (input.parentId) {
    const parent = await findRow(tx, input.parentId);
    if (!parent || parent.archivedAt) throw new ApiError(422, "La cuenta padre no existe o está archivada");
  }

  const cdt = input.cdt;
  const ownBalance = input.ownBalance ?? cdt?.principal ?? "0";

  const [row] = await tx
    .insert(accounts)
    .values({
      userId,
      parentId: input.parentId ?? null,
      name: input.name,
      kind: input.kind,
      institution: input.institution ?? null,
      currency: input.currency,
      ownBalance: toMoney(ownBalance),
      currentDebt: liability ? toMoney(input.currentDebt ?? "0") : null,
      isLiability: liability,
      creditLimit: input.creditLimit ?? null,
      cardType: input.cardType ?? null,
      billingDay: input.billingDay ?? null,
      dueDay: input.dueDay ?? null,
      syncSource: "manual",
      annualRateEa: input.annualRateEa == null ? null : toRate(input.annualRateEa),
      // El rendimiento arranca hoy: no acumula días anteriores a la creación.
      lastAccruedOn: todayInBogota(),
    })
    .returning();
  if (!row) throw new Error("La inserción de la cuenta no devolvió filas");

  if (cdt) {
    await tx.insert(cdts).values({
      accountId: row.id,
      userId,
      principal: toMoney(cdt.principal),
      annualRateEa: cdt.annualRateEa,
      termDays: cdt.termDays,
      startDate: cdt.startDate,
      maturityDate: cdt.maturityDate,
      withholdingTaxRate: cdt.withholdingTaxRate,
      status: cdt.status,
    });
  }

  return { result: await loadAccountDto(tx, row.id), entityId: row.id, before: null };
}

async function updateAccountRecord(tx: DbTransaction, input: UpdateAccountInput): Promise<WriteOutcome<Account>> {
  const existing = await findActiveRow(tx, input.id);
  assertManualAccount(existing);
  const before = await snapshotAccount(tx, input.id);
  const liability = existing.isLiability;

  if (input.kind !== undefined && input.kind !== existing.kind) {
    throw new ApiError(422, "El tipo de cuenta no se puede cambiar; crea una cuenta nueva");
  }
  if (input.currency !== undefined && input.currency !== existing.currency) {
    throw new ApiError(422, "La moneda de una cuenta no se puede cambiar; crea una cuenta nueva");
  }
  if (input.isLiability !== undefined && input.isLiability !== liability) {
    throw new ApiError(422, "El tipo de cuenta define si es un pasivo");
  }
  if (liability && input.ownBalance !== undefined) {
    throw new ApiError(422, "En un pasivo se edita la deuda actual, no el saldo");
  }
  if (!liability && input.currentDebt !== undefined) {
    throw new ApiError(422, "Solo los pasivos tienen deuda actual");
  }
  if (existing.kind !== "credit_card" && (input.creditLimit ?? input.cardType ?? input.billingDay ?? input.dueDay) != null) {
    throw new ApiError(422, "Cupo, tipo y fechas de corte solo aplican a tarjetas de crédito");
  }
  if (input.cdt !== undefined && existing.kind !== "cdt") {
    throw new ApiError(422, "Solo un CDT lleva detalle de CDT");
  }
  if (input.annualRateEa !== undefined && existing.kind !== "cajita") {
    throw new ApiError(422, "Solo una cajita lleva tasa E.A. propia");
  }

  const today = todayInBogota();
  const [existingCdt] = await tx.select().from(cdts).where(eq(cdts.accountId, input.id)).limit(1);
  const wasAccruing = accrualTerms(existing, existingCdt) !== null;

  // Editar no acumula rendimientos: eso lo hace solo el job diario. Los días pendientes los acumula el próximo job.

  const set: Partial<typeof accounts.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) set.name = input.name;
  if (input.institution !== undefined) set.institution = input.institution ?? null;
  if (input.currentDebt !== undefined) set.currentDebt = toMoney(input.currentDebt);
  if (input.creditLimit !== undefined) set.creditLimit = input.creditLimit === null ? null : toMoney(input.creditLimit);
  if (input.cardType !== undefined) set.cardType = input.cardType ?? null;
  if (input.billingDay !== undefined) set.billingDay = input.billingDay ?? null;
  if (input.dueDay !== undefined) set.dueDay = input.dueDay ?? null;
  if (input.annualRateEa !== undefined) set.annualRateEa = input.annualRateEa == null ? null : toRate(input.annualRateEa);

  if (input.parentId !== undefined && input.parentId !== existing.parentId) {
    if (input.parentId !== null) {
      const parent = await findRow(tx, input.parentId);
      if (!parent || parent.archivedAt) throw new ApiError(422, "La cuenta padre no existe o está archivada");
    }
    const active = await listActiveAccounts(tx, existing.userId);
    if (wouldCreateCycle(active.rows.map(toRecord), input.id, input.parentId)) {
      throw new ApiError(422, "Ese padre crearía un ciclo en el árbol de cuentas");
    }
    set.parentId = input.parentId;
  }

  // Saldo propio. Solo cambia con un saldo explícito o con un capital de CDT distinto: editar otros
  // datos, como la tasa o el nombre, conserva los rendimientos acumulados.
  const newPrincipal = input.cdt ? toMoney(input.cdt.principal) : undefined;
  const principalChanged = newPrincipal !== undefined && (!existingCdt || cmp(dec(existingCdt.principal), dec(newPrincipal)) !== 0);
  if (input.ownBalance !== undefined) set.ownBalance = toMoney(input.ownBalance);
  else if (principalChanged) set.ownBalance = newPrincipal;

  // Un saldo fijado a mano (o un capital nuevo) es el valor de hoy: no se acumula el periodo anterior otra vez.
  // Una cuenta que empieza a acumular arranca hoy; desactivar y reactivar no acumula lo que estuvo apagado.
  const setsBalance = input.ownBalance !== undefined || principalChanged;
  const nextRate = input.annualRateEa !== undefined ? input.annualRateEa : existing.annualRateEa;
  const nextCdtStatus = input.cdt?.status ?? existingCdt?.status;
  const accruesNext = existing.kind === "cajita" ? nextRate != null : existing.kind === "cdt" && nextCdtStatus === "active";
  if (setsBalance || (!wasAccruing && accruesNext)) set.lastAccruedOn = today;

  await tx.update(accounts).set(set).where(eq(accounts.id, input.id));

  if (input.cdt) {
    const cdt = input.cdt;
    await tx
      .update(cdts)
      .set({
        principal: toMoney(cdt.principal),
        annualRateEa: cdt.annualRateEa,
        termDays: cdt.termDays,
        startDate: cdt.startDate,
        maturityDate: cdt.maturityDate,
        withholdingTaxRate: cdt.withholdingTaxRate,
        status: cdt.status,
      })
      .where(eq(cdts.accountId, input.id));
  }

  return { result: await loadAccountDto(tx, input.id), entityId: input.id, before };
}

export function createAccount(tx: DbTransaction, userId: string, input: CreateAccountInput, actor?: AuditActor) {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.create", entityType: "account", idempotencyKey: input.idempotencyKey },
    () => createAccountRecord(tx, userId, input),
  );
}

export function updateAccount(tx: DbTransaction, userId: string, input: UpdateAccountInput, actor?: AuditActor) {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.update", entityType: "account", idempotencyKey: input.idempotencyKey },
    () => updateAccountRecord(tx, input),
  );
}

export function archiveAccount(
  tx: DbTransaction,
  userId: string,
  id: string,
  idempotencyKey: string,
  actor?: AuditActor,
) {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.archive", entityType: "account", idempotencyKey },
    async () => {
      const existing = await findActiveRow(tx, id);
      assertManualAccount(existing);
      const before = await snapshotAccount(tx, id);

      const [child] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.parentId, id), isNull(accounts.archivedAt)))
        .limit(1);
      if (child) throw new ApiError(409, "Archiva o mueve primero las subcuentas");

      // Archivar quita el valor del total. Si quedó saldo, el usuario debe llevarlo a cero antes.
      const balance = existing.isLiability ? (existing.currentDebt ?? "0") : existing.ownBalance;
      if (!isZero(dec(balance))) throw new ApiError(409, "Deja el saldo en cero antes de archivar");

      await tx
        .update(accounts)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(eq(accounts.id, id));

      return { result: await loadAccountDto(tx, id), entityId: id, before };
    },
  );
}

// ---------- Escrituras de las herramientas MCP ----------

// Crea la cuenta si no llega id y la actualiza si llega. Ambos casos quedan como "accounts.upsert".
export function upsertAccountMcp(
  tx: DbTransaction,
  userId: string,
  input: UpsertAccountMcpInput,
  actor: AuditActor,
): Promise<WriteResult<Account>> {
  const { id, ...fields } = input;
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.upsert", entityType: "account", idempotencyKey: input.idempotencyKey },
    () => {
      if (id !== undefined) return updateAccountRecord(tx, { ...fields, id });
      const { name, kind, currency } = fields;
      if (name === undefined || kind === undefined || currency === undefined) {
        throw new ApiError(422, "Para crear una cuenta faltan nombre, tipo o moneda");
      }
      return createAccountRecord(tx, userId, { ...fields, name, kind, currency });
    },
  );
}

// Crea o actualiza un nodo CDT. Su padre es la cuenta o cajita donde vive.
export function upsertCdtMcp(
  tx: DbTransaction,
  userId: string,
  input: UpsertCdtMcpInput,
  actor: AuditActor,
): Promise<WriteResult<Account>> {
  const { id, ...fields } = input;
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "cdts.upsert", entityType: "account", idempotencyKey: input.idempotencyKey },
    () => {
      if (id !== undefined) return updateAccountRecord(tx, { ...fields, id });
      return createAccountRecord(tx, userId, { ...fields, kind: "cdt" });
    },
  );
}

export function updateManualBalance(
  tx: DbTransaction,
  userId: string,
  input: UpdateManualBalanceInput,
  actor: AuditActor,
): Promise<WriteResult<Account>> {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.update_balance", entityType: "account", idempotencyKey: input.idempotencyKey },
    async () => {
      const existing = await findActiveRow(tx, input.accountId);
      assertManualAccount(existing);
      if (existing.isLiability) throw new ApiError(422, "En un pasivo se edita la deuda actual, no el saldo");
      const before = await snapshotAccount(tx, input.accountId);

      // Un saldo fijado a mano es el valor de hoy: los rendimientos anteriores ya están dentro.
      await tx
        .update(accounts)
        .set({ ownBalance: toMoney(input.ownBalance), lastAccruedOn: todayInBogota(), updatedAt: new Date() })
        .where(eq(accounts.id, input.accountId));

      return { result: await loadAccountDto(tx, input.accountId), entityId: input.accountId, before };
    },
  );
}

export function updateCardDebt(
  tx: DbTransaction,
  userId: string,
  input: UpdateCardDebtInput,
  actor: AuditActor,
): Promise<WriteResult<Account>> {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.update_card_debt", entityType: "account", idempotencyKey: input.idempotencyKey },
    async () => {
      const existing = await findActiveRow(tx, input.accountId);
      assertManualAccount(existing);
      if (!existing.isLiability) throw new ApiError(422, "Solo los pasivos tienen deuda actual");
      if (input.creditLimit !== undefined && existing.kind !== "credit_card") {
        throw new ApiError(422, "El cupo solo aplica a tarjetas de crédito");
      }
      const before = await snapshotAccount(tx, input.accountId);

      const set: Partial<typeof accounts.$inferInsert> = {
        currentDebt: toMoney(input.currentDebt),
        updatedAt: new Date(),
      };
      if (input.creditLimit !== undefined) set.creditLimit = toMoney(input.creditLimit);
      await tx.update(accounts).set(set).where(eq(accounts.id, input.accountId));

      return { result: await loadAccountDto(tx, input.accountId), entityId: input.accountId, before };
    },
  );
}

// ---------- Orden de cuentas ----------

// Posición previa de cada cuenta de un nivel. Con esto la reversión devuelve el orden tal como estaba.
export interface ReorderSnapshot {
  parentId: string | null;
  sortOrders: { id: string; sortOrder: number }[];
}

// Lo que quedó tras reordenar: el nivel y la lista en su nuevo orden.
export interface ReorderResult {
  parentId: string | null;
  accountIds: string[];
}

// Entidad de la bitácora para las reordenaciones de las raíces (no hay un id de cuenta que lo identifique).
const ROOT_ORDER_ENTITY_ID = "root";

// Candado por usuario de las posiciones. Lo toman las reordenaciones y las reversiones.
// Las altas y los cambios de padre toman el mismo candado en el trigger accounts_sort_order (migración 0011).
async function lockAccountOrder(tx: DbTransaction, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`lino_account_order:${userId}`}, 0))`);
}

function siblingsOf(userId: string, parentId: string | null) {
  return and(
    eq(accounts.userId, userId),
    parentId === null ? isNull(accounts.parentId) : eq(accounts.parentId, parentId),
    isNull(accounts.archivedAt),
  );
}

// Fija el orden de las cuentas activas de un nivel. Las sincronizadas también se reordenan: su orden es del usuario.
async function reorderRecord(tx: DbTransaction, userId: string, input: ReorderAccountsInput): Promise<WriteOutcome<ReorderResult>> {
  const { parentId } = input;
  if (parentId !== null) {
    const parent = await findRow(tx, parentId);
    if (!parent || parent.userId !== userId || parent.archivedAt) {
      throw new ApiError(422, "La cuenta padre no existe o está archivada");
    }
  }

  // Las filas se bloquean antes que el candado de usuario, en orden de id, como el resto de escrituras.
  const siblings = await tx
    .select({ id: accounts.id, sortOrder: accounts.sortOrder })
    .from(accounts)
    .where(siblingsOf(userId, parentId))
    .orderBy(accounts.id)
    .for("update");
  const current = new Map(siblings.map((row) => [row.id, row.sortOrder]));

  // Debe venir exactamente el conjunto de cuentas activas del nivel. Una cuenta ajena no aparece aquí y también se rechaza.
  const ids = input.accountIds;
  const complete = ids.length === current.size && new Set(ids).size === ids.length && ids.every((id) => current.has(id));
  if (!complete) {
    throw new ApiError(422, "La lista debe tener exactamente las cuentas activas de ese nivel, una sola vez cada una");
  }

  await lockAccountOrder(tx, userId);
  const before: ReorderSnapshot = {
    parentId,
    sortOrders: ids.map((id) => ({ id, sortOrder: current.get(id) ?? 0 })),
  };
  for (const [position, id] of ids.entries()) {
    if (current.get(id) !== position) {
      await tx.update(accounts).set({ sortOrder: position }).where(eq(accounts.id, id));
    }
  }

  return {
    result: { parentId, accountIds: ids },
    entityId: parentId ?? ROOT_ORDER_ENTITY_ID,
    before,
  };
}

export function reorderAccounts(tx: DbTransaction, userId: string, input: ReorderAccountsInput, actor?: AuditActor) {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "accounts.reorder", entityType: "account", idempotencyKey: input.idempotencyKey },
    () => reorderRecord(tx, userId, input),
  );
}

// Devuelve el orden previo de una reordenación. Solo procede si el nivel y las posiciones siguen como
// quedaron al reordenar. Si hubo un cambio posterior, falla y no toca nada: así no se pisa un orden más reciente.
export async function restoreAccountOrder(
  tx: DbTransaction,
  userId: string,
  before: ReorderSnapshot,
  after: ReorderResult,
): Promise<void> {
  const ids = before.sortOrders.map((entry) => entry.id);
  if (ids.length === 0) return;

  const rows = await tx
    .select({ id: accounts.id, parentId: accounts.parentId, sortOrder: accounts.sortOrder })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), inArray(accounts.id, ids)))
    .orderBy(accounts.id)
    .for("update");
  if (rows.length !== ids.length) throw new ApiError(409, "Una cuenta de esta reordenación ya no existe");

  const afterPosition = new Map(after.accountIds.map((id, position) => [id, position]));
  for (const row of rows) {
    if (row.parentId !== before.parentId || row.sortOrder !== afterPosition.get(row.id)) {
      throw new ApiError(409, "El orden cambió después de esta reordenación. Revierte primero los cambios más recientes.");
    }
  }

  await lockAccountOrder(tx, userId);
  for (const entry of before.sortOrders) {
    await tx.update(accounts).set({ sortOrder: entry.sortOrder }).where(eq(accounts.id, entry.id));
  }
}

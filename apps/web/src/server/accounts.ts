import { and, eq, isNull } from "drizzle-orm";
import {
  type Account,
  type AccountKind,
  type CdtDetail,
  type CreateAccountInput,
  type CurrencyCode,
  type UpdateAccountInput,
} from "@lino/contracts";
import {
  type AccountRecord,
  type AccountTreeNode,
  buildAccountTree,
  dec,
  type FxRateLookup,
  isZero,
  MONEY_SCALE,
  toFixed,
  wouldCreateCycle,
} from "@lino/core";
import { accounts, cdts, type DbTransaction } from "@lino/db";
import type { AccountTreeNodeDto, AccountsResponse } from "@/lib/dto";
import { ApiError } from "./errors";
import { idempotentWrite } from "./audit";

type AccountRow = typeof accounts.$inferSelect;
type CdtRow = typeof cdts.$inferSelect;

// Pasivos: su saldo es la deuda y resta en el neto. Su cupo suma al poder de compra.
const LIABILITY_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(["credit_card", "loan"]);

export function toMoney(value: string): string {
  return toFixed(dec(value), MONEY_SCALE);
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

export interface ActiveAccounts {
  rows: AccountRow[];
  cdtById: Map<string, CdtRow>;
}

// Cuentas no archivadas del usuario de la transacción (RLS filtra por usuario).
export async function listActiveAccounts(tx: DbTransaction): Promise<ActiveAccounts> {
  const rows = await tx.select().from(accounts).where(isNull(accounts.archivedAt)).orderBy(accounts.createdAt);
  const cdtRows = await tx.select().from(cdts);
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

  return {
    nativeCurrency,
    summary: tree.summary,
    roots: tree.roots.map(attach),
    accounts: [...dtoById.values()],
  };
}

async function findRow(tx: DbTransaction, id: string): Promise<AccountRow | undefined> {
  const [row] = await tx.select().from(accounts).where(eq(accounts.id, id)).limit(1);
  return row;
}

async function findActiveRow(tx: DbTransaction, id: string): Promise<AccountRow> {
  const row = await findRow(tx, id);
  if (!row || row.archivedAt) throw new ApiError(404, "Cuenta no encontrada");
  return row;
}

export async function loadAccountDto(tx: DbTransaction, id: string): Promise<Account> {
  const row = await findRow(tx, id);
  if (!row) throw new ApiError(404, "Cuenta no encontrada");
  const [cdt] = await tx.select().from(cdts).where(eq(cdts.accountId, id)).limit(1);
  return toAccountDto(row, cdt);
}

export function createAccount(tx: DbTransaction, userId: string, input: CreateAccountInput) {
  return idempotentWrite(
    tx,
    { userId, toolName: "accounts.create", entityType: "account", idempotencyKey: input.idempotencyKey },
    async () => {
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
    },
  );
}

export function updateAccount(tx: DbTransaction, userId: string, input: UpdateAccountInput) {
  return idempotentWrite(
    tx,
    { userId, toolName: "accounts.update", entityType: "account", idempotencyKey: input.idempotencyKey },
    async () => {
      const existing = await findActiveRow(tx, input.id);
      const before = await loadAccountDto(tx, input.id);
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

      const set: Partial<typeof accounts.$inferInsert> = { updatedAt: new Date() };
      if (input.name !== undefined) set.name = input.name;
      if (input.institution !== undefined) set.institution = input.institution ?? null;
      if (input.ownBalance !== undefined) set.ownBalance = toMoney(input.ownBalance);
      if (input.currentDebt !== undefined) set.currentDebt = toMoney(input.currentDebt);
      if (input.creditLimit !== undefined) set.creditLimit = input.creditLimit === null ? null : toMoney(input.creditLimit);
      if (input.cardType !== undefined) set.cardType = input.cardType ?? null;
      if (input.billingDay !== undefined) set.billingDay = input.billingDay ?? null;
      if (input.dueDay !== undefined) set.dueDay = input.dueDay ?? null;

      if (input.parentId !== undefined && input.parentId !== existing.parentId) {
        if (input.parentId !== null) {
          const parent = await findRow(tx, input.parentId);
          if (!parent || parent.archivedAt) throw new ApiError(422, "La cuenta padre no existe o está archivada");
        }
        const active = await listActiveAccounts(tx);
        if (wouldCreateCycle(active.rows.map(toRecord), input.id, input.parentId)) {
          throw new ApiError(422, "Ese padre crearía un ciclo en el árbol de cuentas");
        }
        set.parentId = input.parentId;
      }

      // El valor de un CDT es su capital hasta que se devengue el interés (M3). Si cambia el capital
      // y no llega un saldo explícito, el saldo propio sigue al capital.
      if (input.cdt && input.ownBalance === undefined) set.ownBalance = toMoney(input.cdt.principal);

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
    },
  );
}

export function archiveAccount(tx: DbTransaction, userId: string, id: string, idempotencyKey: string) {
  return idempotentWrite(tx, { userId, toolName: "accounts.archive", entityType: "account", idempotencyKey }, async () => {
    const existing = await findActiveRow(tx, id);
    const before = await loadAccountDto(tx, id);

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
  });
}


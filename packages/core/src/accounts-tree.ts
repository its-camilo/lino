import type { AccountKind, CurrencyCode } from "@lino/contracts";
import { add, dec, type Dec, MONEY_SCALE, mul, round, sub, toFixed } from "./decimal";
import { type FxRateLookup, resolveFxRate } from "./fx";

// Cuenta tal como sale de la base. Quien llama excluye las archivadas antes de construir el árbol.
export interface AccountRecord {
  id: string;
  parentId: string | null;
  name: string;
  kind: AccountKind;
  currency: CurrencyCode;
  // Saldo propio en moneda de la cuenta. En pasivos no se usa: la deuda es currentDebt.
  ownBalance: string;
  // Si es true, currentDebt es lo que se debe y resta en el neto.
  isLiability: boolean;
  creditLimit: string | null;
  currentDebt: string | null;
}

export interface AccountTreeNode extends AccountRecord {
  // Valor propio neto en moneda nativa: activo propio menos deuda propia. No incluye hijos.
  ownBalanceNative: string;
  // Valor del subárbol en moneda nativa: propio más hijos, neto de deudas.
  subtreeBalanceNative: string;
  children: AccountTreeNode[];
}

export interface AccountTreeSummary {
  grossBalance: string;
  totalDebt: string;
  netWorth: string;
  availableCredit: string;
  buyingPower: string;
}

export interface AccountTree {
  nativeCurrency: CurrencyCode;
  roots: AccountTreeNode[];
  summary: AccountTreeSummary;
}

interface Totals {
  gross: Dec;
  debt: Dec;
  credit: Dec;
}

const ZERO = dec("0");

function addTotals(a: Totals, b: Totals): Totals {
  return { gross: add(a.gross, b.gross), debt: add(a.debt, b.debt), credit: add(a.credit, b.credit) };
}

// True si asignar candidateParentId como padre de accountId cerraría un ciclo.
// Sube por los ancestros del candidato. Si el árbol ya tenía un ciclo que no pasa por accountId,
// devuelve false: ese ciclo lo reporta buildAccountTree.
export function wouldCreateCycle(
  accounts: readonly Pick<AccountRecord, "id" | "parentId">[],
  accountId: string,
  candidateParentId: string | null,
): boolean {
  if (candidateParentId === null) return false;
  if (candidateParentId === accountId) return true;

  const parentById = new Map(accounts.map((a) => [a.id, a.parentId]));
  const seen = new Set<string>();
  let cursor: string | null | undefined = candidateParentId;

  while (cursor !== null && cursor !== undefined) {
    if (cursor === accountId) return true;
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = parentById.get(cursor);
  }
  return false;
}

// Construye el árbol y los totales en moneda nativa, sin doble conteo:
//  - cada cuenta aporta su valor propio una sola vez;
//  - el subárbol suma propio y los subárboles de sus hijos;
//  - el total suma solo las raíces;
//  - las deudas (pasivos) restan en el neto;
//  - el cupo disponible de tarjetas suma al poder de compra, con max(0, cupo − deuda).
// fxRates debe contener tasas de una sola fecha.
export function buildAccountTree(
  accounts: readonly AccountRecord[],
  fxRates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
): AccountTree {
  const byId = new Map<string, AccountRecord>();
  for (const account of accounts) {
    if (byId.has(account.id)) throw new Error(`Cuenta duplicada: ${account.id}`);
    byId.set(account.id, account);
  }

  const childrenOf = new Map<string, AccountRecord[]>();
  const rootRecords: AccountRecord[] = [];
  for (const account of accounts) {
    if (account.parentId === null) {
      rootRecords.push(account);
      continue;
    }
    if (!byId.has(account.parentId)) {
      throw new Error(`La cuenta ${account.id} apunta a un padre inexistente`);
    }
    const siblings = childrenOf.get(account.parentId) ?? [];
    siblings.push(account);
    childrenOf.set(account.parentId, siblings);
  }

  const nativeRateByCurrency = new Map<CurrencyCode, Dec>();
  const toNative = (amount: string, currency: CurrencyCode): Dec => {
    let rate = nativeRateByCurrency.get(currency);
    if (!rate) {
      rate = dec(resolveFxRate(currency, nativeCurrency, fxRates));
      nativeRateByCurrency.set(currency, rate);
    }
    return round(mul(dec(amount), rate), MONEY_SCALE);
  };

  const ownTotals = (account: AccountRecord): Totals => {
    const gross = account.isLiability ? ZERO : toNative(account.ownBalance, account.currency);
    const debt = account.isLiability ? toNative(account.currentDebt ?? "0", account.currency) : ZERO;

    let credit = ZERO;
    if (account.kind === "credit_card" && account.creditLimit !== null) {
      const used = dec(account.currentDebt ?? "0");
      const limit = dec(account.creditLimit);
      const available = sub(limit, used);
      const clamped = available.n < 0n ? ZERO : available;
      credit = toNative(toFixed(clamped, MONEY_SCALE), account.currency);
    }

    return { gross, debt, credit };
  };

  const visited = new Set<string>();

  const build = (account: AccountRecord): { node: AccountTreeNode; totals: Totals } => {
    if (visited.has(account.id)) {
      throw new Error(`Ciclo en el árbol de cuentas en ${account.id}`);
    }
    visited.add(account.id);

    const own = ownTotals(account);
    let subtree = own;
    const children: AccountTreeNode[] = [];
    for (const child of childrenOf.get(account.id) ?? []) {
      const built = build(child);
      subtree = addTotals(subtree, built.totals);
      children.push(built.node);
    }

    const node: AccountTreeNode = {
      ...account,
      ownBalanceNative: toFixed(sub(own.gross, own.debt), MONEY_SCALE),
      subtreeBalanceNative: toFixed(sub(subtree.gross, subtree.debt), MONEY_SCALE),
      children,
    };
    return { node, totals: subtree };
  };

  let total: Totals = { gross: ZERO, debt: ZERO, credit: ZERO };
  const roots: AccountTreeNode[] = [];
  for (const root of rootRecords) {
    const built = build(root);
    total = addTotals(total, built.totals);
    roots.push(built.node);
  }

  // Las cuentas que no se alcanzan desde una raíz están en un ciclo.
  if (visited.size !== byId.size) {
    throw new Error("El árbol de cuentas tiene un ciclo");
  }

  const netWorth = sub(total.gross, total.debt);
  return {
    nativeCurrency,
    roots,
    summary: {
      grossBalance: toFixed(total.gross, MONEY_SCALE),
      totalDebt: toFixed(total.debt, MONEY_SCALE),
      netWorth: toFixed(netWorth, MONEY_SCALE),
      availableCredit: toFixed(total.credit, MONEY_SCALE),
      buyingPower: toFixed(add(netWorth, total.credit), MONEY_SCALE),
    },
  };
}

import type { AccountKind, CurrencyCode } from "@lino/contracts";
import { add, cmp, dec, type Dec, MONEY_SCALE, sub, toFixed } from "./decimal";
import { convertAmount, type FxRateLookup } from "./fx";

// Productos de crédito: tarjetas y préstamos. Su saldo es una deuda y solo las tarjetas tienen cupo.
const CREDIT_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(["credit_card", "loan"]);

export function isCreditKind(kind: AccountKind): boolean {
  return CREDIT_KINDS.has(kind);
}

// Cupo, deuda y disponible en la moneda del producto. Todo en texto decimal con MONEY_SCALE.
export interface CreditAmounts {
  // Null si el producto no tiene cupo (un préstamo, o una tarjeta sin cupo cargado).
  creditLimit: string | null;
  currentDebt: string;
  // max(cupo − deuda, 0). Null si no hay cupo.
  available: string | null;
}

export function creditAmounts(input: { creditLimit: string | null; currentDebt: string | null }): CreditAmounts {
  const debt = toFixed(dec(input.currentDebt ?? "0"), MONEY_SCALE);
  if (input.creditLimit === null) return { creditLimit: null, currentDebt: debt, available: null };

  const limit = toFixed(dec(input.creditLimit), MONEY_SCALE);
  const left = sub(dec(limit), dec(debt));
  const available = cmp(left, dec("0")) < 0 ? dec("0") : left;
  return { creditLimit: limit, currentDebt: debt, available: toFixed(available, MONEY_SCALE) };
}

// Los mismos tres valores en moneda nativa del usuario. La conversión usa las tasas de la fecha.
export interface CreditNativeAmounts {
  creditLimitNative: string | null;
  currentDebtNative: string;
  availableNative: string | null;
}

export function creditNativeAmounts(
  amounts: CreditAmounts,
  currency: CurrencyCode,
  nativeCurrency: CurrencyCode,
  rates: readonly FxRateLookup[],
): CreditNativeAmounts {
  const toNative = (amount: string) => convertAmount(amount, currency, nativeCurrency, rates);
  return {
    creditLimitNative: amounts.creditLimit === null ? null : toNative(amounts.creditLimit),
    currentDebtNative: toNative(amounts.currentDebt),
    availableNative: amounts.available === null ? null : toNative(amounts.available),
  };
}

// Totales de la sección Créditos en moneda nativa. El cupo y el disponible solo suman productos con cupo.
// El disponible es la suma de los disponibles de cada producto: la deuda de uno no compensa el cupo de otro.
export interface CreditTotals {
  creditLimit: string;
  currentDebt: string;
  available: string;
}

export function sumCreditTotals(products: readonly CreditNativeAmounts[]): CreditTotals {
  const zero = dec("0");
  let limit: Dec = zero;
  let debt: Dec = zero;
  let available: Dec = zero;
  for (const product of products) {
    debt = add(debt, dec(product.currentDebtNative));
    if (product.creditLimitNative !== null) limit = add(limit, dec(product.creditLimitNative));
    if (product.availableNative !== null) available = add(available, dec(product.availableNative));
  }
  return {
    creditLimit: toFixed(limit, MONEY_SCALE),
    currentDebt: toFixed(debt, MONEY_SCALE),
    available: toFixed(available, MONEY_SCALE),
  };
}

// Recorrido en preorden: cada nodo antes que sus hijos, en el orden de los hermanos.
export function preorder<T extends { children: T[] }>(nodes: readonly T[]): T[] {
  return nodes.flatMap((node) => [node, ...preorder(node.children)]);
}

// Vista de activos del árbol. Quita los créditos y sube sus subcuentas a la posición del crédito, para que
// ninguna cuenta quede oculta. El subtotal de cada nodo se recalcula: su propio valor más los subtotales de
// los hijos visibles, sin la deuda de los créditos. Las subcuentas conservan su padre real (el crédito),
// que es el que usa el reordenamiento.
export interface AssetViewNode<Self> {
  kind: AccountKind;
  ownBalanceNative: string;
  subtreeBalanceNative: string;
  children: Self[];
}

export function withoutCreditNodes<T extends AssetViewNode<T>>(nodes: readonly T[]): T[] {
  return nodes.flatMap((node) => {
    const children = withoutCreditNodes(node.children);
    if (isCreditKind(node.kind)) return children;

    const subtree = children.reduce((sum, child) => add(sum, dec(child.subtreeBalanceNative)), dec(node.ownBalanceNative));
    return [{ ...node, children, subtreeBalanceNative: toFixed(subtree, MONEY_SCALE) }];
  });
}

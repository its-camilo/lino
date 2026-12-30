import type { TransactionType } from "@lino/contracts";
import { add, cmp, dec, type Dec, MONEY_SCALE, sub, toFixed } from "@lino/core";
import { ApiError } from "./errors";

// Estado de una cuenta antes de un movimiento.
export interface MovementAccount {
  id: string;
  currency: string;
  isLiability: boolean;
  ownBalance: string;
  currentDebt: string | null;
}

export interface MovementInput {
  type: TransactionType;
  amount: string;
  currency: string;
  fromAccountId: string | null;
  toAccountId: string | null;
}

// Saldos nuevos de una cuenta. currentDebt es null si la cuenta no es pasivo.
export interface BalanceChange {
  accountId: string;
  ownBalance: string;
  currentDebt: string | null;
}

// Reglas de cada tipo de movimiento:
//  - ingreso y rendimiento: solo destino; suma al saldo (o baja la deuda si es pasivo).
//  - gasto y comisión: solo origen; resta al saldo (o sube la deuda si es pasivo).
//  - transferencia: origen y destino propios; resta de uno y suma al otro.
//  - ajuste de valoración: solo destino, monto con signo; solo cuentas de activo.
// La moneda del movimiento debe ser la de cada cuenta que toca.
export function planMovement(
  input: MovementInput,
  from: MovementAccount | undefined,
  to: MovementAccount | undefined,
): BalanceChange[] {
  const amount = dec(input.amount);

  for (const account of [from, to]) {
    if (account && account.currency !== input.currency) {
      throw new ApiError(422, `El movimiento debe usar la moneda de la cuenta (${account.currency})`);
    }
  }

  const needs = (condition: boolean, message: string) => {
    if (!condition) throw new ApiError(422, message);
  };

  switch (input.type) {
    case "income":
    case "yield": {
      needs(to !== undefined && from === undefined, "Un ingreso o rendimiento tiene solo cuenta destino");
      return [credit(to as MovementAccount, amount)];
    }
    case "expense":
    case "fee": {
      needs(from !== undefined && to === undefined, "Un gasto o comisión tiene solo cuenta origen");
      return [debit(from as MovementAccount, amount)];
    }
    case "transfer": {
      needs(from !== undefined && to !== undefined, "Una transferencia requiere cuenta origen y destino");
      return [debit(from as MovementAccount, amount), credit(to as MovementAccount, amount)];
    }
    case "valuation_adjustment": {
      needs(to !== undefined && from === undefined, "Un ajuste de valoración usa solo la cuenta destino");
      const account = to as MovementAccount;
      needs(!account.isLiability, "Para un pasivo registra el movimiento de deuda, no un ajuste de valoración");
      return [{ accountId: account.id, ownBalance: toFixed(add(dec(account.ownBalance), amount), MONEY_SCALE), currentDebt: null }];
    }
  }
}

// Entrada de dinero: sube el saldo de un activo o baja la deuda de un pasivo.
function credit(account: MovementAccount, amount: Dec): BalanceChange {
  if (account.isLiability) {
    const debt = sub(dec(account.currentDebt ?? "0"), amount);
    if (cmp(debt, dec("0")) < 0) {
      throw new ApiError(422, "El pago supera la deuda de la cuenta");
    }
    return { accountId: account.id, ownBalance: account.ownBalance, currentDebt: toFixed(debt, MONEY_SCALE) };
  }
  return {
    accountId: account.id,
    ownBalance: toFixed(add(dec(account.ownBalance), amount), MONEY_SCALE),
    currentDebt: null,
  };
}

// Salida de dinero: baja el saldo de un activo o sube la deuda de un pasivo.
function debit(account: MovementAccount, amount: Dec): BalanceChange {
  if (account.isLiability) {
    const debt = add(dec(account.currentDebt ?? "0"), amount);
    return { accountId: account.id, ownBalance: account.ownBalance, currentDebt: toFixed(debt, MONEY_SCALE) };
  }
  return {
    accountId: account.id,
    ownBalance: toFixed(sub(dec(account.ownBalance), amount), MONEY_SCALE),
    currentDebt: null,
  };
}

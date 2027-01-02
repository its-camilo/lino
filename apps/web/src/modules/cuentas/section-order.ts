import type { AccountKind } from "@lino/contracts";
import { isCreditKind } from "@lino/core";

// Orden de una sección (activos o créditos) dentro de un nivel del árbol.
// El servidor guarda un solo orden por nivel, que incluye activos y créditos. Cambiar una sección
// no debe mover la otra, así que la lista enviada es el nivel completo con solo las posiciones de
// esa sección reemplazadas.

export interface OrderableAccount {
  id: string;
  parentId: string | null;
  kind: AccountKind;
}

export interface LevelOrderPlan {
  parentId: string | null;
  // Todas las cuentas activas del nivel, en el orden nuevo. Es lo que acepta POST /api/accounts/reorder.
  accountIds: string[];
}

// `accounts` va en el orden que entrega el servidor (posición entre hermanas). Los hermanos de un nivel
// conservan ese orden relativo al filtrar.
export function planSectionMove(
  accounts: readonly OrderableAccount[],
  id: string,
  direction: -1 | 1,
): LevelOrderPlan | null {
  const target = accounts.find((account) => account.id === id);
  if (!target) return null;

  const credit = isCreditKind(target.kind);
  const level = accounts.filter((account) => account.parentId === target.parentId);
  const section = level.filter((account) => isCreditKind(account.kind) === credit);

  const index = section.findIndex((account) => account.id === id);
  const other = index + direction;
  if (index < 0 || other < 0 || other >= section.length) return null;

  const moved = section.slice();
  [moved[index], moved[other]] = [moved[other]!, moved[index]!];

  // Las posiciones de la sección reciben la nueva secuencia; las de la otra sección no cambian.
  let next = 0;
  const accountIds = level.map((account) => (isCreditKind(account.kind) === credit ? moved[next++]!.id : account.id));
  return { parentId: target.parentId, accountIds };
}

export function canMoveInSection(accounts: readonly OrderableAccount[], id: string, direction: -1 | 1): boolean {
  return planSectionMove(accounts, id, direction) !== null;
}

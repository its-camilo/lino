import { and, eq, inArray, isNull } from "drizzle-orm";
import type { CurrencyCode } from "@lino/contracts";
import { accrue, add, bogotaDate, cmp, convertAmount, dec, type Dec, type FxRateLookup } from "@lino/core";
import { auditLogs, accounts, cdts, type Db, type DbTransaction, withUserContext } from "@lino/db";

// Rendimientos diarios de cajitas y CDT. El job corre dentro del cron nocturno, antes de los snapshots.
// Cada cuenta que acumula deja una entrada en la bitácora (actor system, clave "accrual:<cuenta>:<día>").

type AccountRow = typeof accounts.$inferSelect;
type CdtRow = typeof cdts.$inferSelect;

export const ACCRUAL_TOOL = "accrual.daily";
const ACCRUAL_ACTOR_LABEL = "rendimientos diarios";

// Estado de la cuenta que toca el rendimiento. Sirve de "antes" y de "después" en la bitácora.
export interface AccrualSnapshot {
  ownBalance: string;
  lastAccruedOn: string | null;
  // Estado del CDT. Null si la cuenta no es un CDT.
  cdtStatus: string | null;
}

export interface AccrualTerms {
  annualRateEa: string;
  startDate?: string;
  maturityDate?: string;
}

// Tasa y ventana con las que una cuenta acumula. Null si no acumula: cajita sin tasa o CDT que no está activo.
export function accrualTerms(row: AccountRow, cdt: CdtRow | undefined): AccrualTerms | null {
  if (row.kind === "cajita") {
    return row.annualRateEa === null ? null : { annualRateEa: row.annualRateEa };
  }
  if (row.kind === "cdt" && cdt && cdt.status === "active") {
    return { annualRateEa: cdt.annualRateEa, startDate: cdt.startDate, maturityDate: cdt.maturityDate };
  }
  return null;
}

function snapshotOf(row: AccountRow, cdt: CdtRow | undefined): AccrualSnapshot {
  return { ownBalance: row.ownBalance, lastAccruedOn: row.lastAccruedOn, cdtStatus: cdt?.status ?? null };
}

export function sameAccrualState(a: AccrualSnapshot, b: AccrualSnapshot): boolean {
  return cmp(dec(a.ownBalance), dec(b.ownBalance)) === 0 && a.lastAccruedOn === b.lastAccruedOn && a.cdtStatus === b.cdtStatus;
}

// Día civil de Bogotá de este instante.
export function todayInBogota(): string {
  return bogotaDate(new Date().toISOString());
}

// Acumula hasta `today` una cuenta ya bloqueada y escribe saldo, fecha y estado del CDT.
// Devuelve el estado antes y después, o null si no había nada que escribir.
async function accrueRow(
  tx: DbTransaction,
  row: AccountRow,
  cdt: CdtRow | undefined,
  terms: AccrualTerms,
  today: string,
): Promise<{ before: AccrualSnapshot; after: AccrualSnapshot; days: number; interest: string } | null> {
  const before = snapshotOf(row, cdt);
  const result = accrue({
    balance: row.ownBalance,
    annualRateEa: terms.annualRateEa,
    // Una cuenta sin fecha (anterior a la migración) arranca hoy: no acumula retroactivamente.
    lastAccruedOn: row.lastAccruedOn ?? today,
    today,
    ...(terms.startDate !== undefined ? { startDate: terms.startDate } : {}),
    ...(terms.maturityDate !== undefined ? { maturityDate: terms.maturityDate } : {}),
  });

  const vence = cdt !== undefined && result.matured;
  if (result.days === 0 && !vence && result.lastAccruedOn === row.lastAccruedOn) return null;

  const cdtStatus = vence ? "matured" : before.cdtStatus;
  await tx
    .update(accounts)
    .set({ ownBalance: result.balance, lastAccruedOn: result.lastAccruedOn, updatedAt: new Date() })
    .where(eq(accounts.id, row.id));
  if (vence) await tx.update(cdts).set({ status: "matured" }).where(eq(cdts.accountId, row.id));

  const after: AccrualSnapshot = { ownBalance: result.balance, lastAccruedOn: result.lastAccruedOn, cdtStatus };
  return { before, after, days: result.days, interest: result.interest };
}

// Acumula los rendimientos de un usuario hasta `today`. Corre dentro de su transacción con RLS.
// Bloquea las cuentas con FOR UPDATE en orden de id, igual que las transacciones: dos corridas simultáneas
// no acumulan el mismo día dos veces y no se bloquean en orden cruzado.
// Devuelve cuántas cuentas acumularon.
export async function accrueUserYields(tx: DbTransaction, userId: string, today: string): Promise<number> {
  // Las cuentas sincronizadas no se tocan: su saldo lo escribe la integración.
  const rows = await tx
    .select()
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        isNull(accounts.archivedAt),
        eq(accounts.syncSource, "manual"),
        inArray(accounts.kind, ["cajita", "cdt"]),
      ),
    )
    .orderBy(accounts.id)
    .for("update");
  if (rows.length === 0) return 0;

  const cdtRows = await tx
    .select()
    .from(cdts)
    .where(and(eq(cdts.userId, userId), inArray(cdts.accountId, rows.map((row) => row.id))));
  const cdtById = new Map(cdtRows.map((cdt) => [cdt.accountId, cdt]));

  let accrued = 0;
  for (const row of rows) {
    const cdt = cdtById.get(row.id);
    const terms = accrualTerms(row, cdt);
    if (!terms) continue;

    const outcome = await accrueRow(tx, row, cdt, terms, today);
    if (!outcome) continue;

    // Solo los días con interés o el vencimiento dejan bitácora. Un cambio sin días (CDT antes de su inicio)
    // solo mueve la fecha.
    if (outcome.days > 0 || outcome.after.cdtStatus !== outcome.before.cdtStatus) {
      await tx.insert(auditLogs).values({
        userId,
        actorType: "system",
        actorLabel: ACCRUAL_ACTOR_LABEL,
        toolName: ACCRUAL_TOOL,
        entityType: "account",
        entityId: row.id,
        beforeJson: outcome.before,
        afterJson: { ...outcome.after, interest: outcome.interest, days: outcome.days },
        idempotencyKey: `accrual:${row.id}:${today}`,
        confirmedAt: new Date(),
      });
      accrued += 1;
    }
  }
  return accrued;
}

export interface AccrualRunResult {
  users: number;
  // Cuentas que acumularon en esta corrida.
  accounts: number;
  // Usuarios cuyo acumulado falló. Los demás sí se procesan.
  failed: number;
}

// Corre el acumulado para cada usuario. Un usuario que falla no detiene a los demás; el fallo se reporta.
export async function runAccrualJob(db: Db, userIds: readonly string[], today: string): Promise<AccrualRunResult> {
  let accrued = 0;
  let failed = 0;
  for (const userId of userIds) {
    try {
      accrued += await withUserContext(db, userId, (tx) => accrueUserYields(tx, userId, today));
    } catch (error) {
      failed += 1;
      console.error("Rendimientos fallidos para un usuario:", error instanceof Error ? error.message : "error");
    }
  }
  return { users: userIds.length, accounts: accrued, failed };
}

// Cuentas con rendimiento de un usuario en moneda nativa, con el saldo de hoy. Son la base de las previsiones.
export interface YieldAccount {
  id: string;
  // Saldo propio hoy convertido a la moneda nativa con las tasas de hoy.
  balance: string;
  annualRateEa: string;
  startDate?: string;
  maturityDate?: string;
}

export function yieldAccountsOf(
  rows: readonly AccountRow[],
  cdtById: ReadonlyMap<string, CdtRow>,
  rates: readonly FxRateLookup[],
  nativeCurrency: CurrencyCode,
): YieldAccount[] {
  const result: YieldAccount[] = [];
  for (const row of rows) {
    if (row.syncSource !== "manual") continue;
    const terms = accrualTerms(row, cdtById.get(row.id));
    if (!terms) continue;
    const currency = row.currency as CurrencyCode;
    result.push({
      id: row.id,
      balance: convertAmount(row.ownBalance, currency, nativeCurrency, rates),
      ...terms,
    });
  }
  return result;
}

// Suma de montos en texto decimal. Sin pasar por `number`.
export function sumDecimals(values: readonly string[]): Dec {
  return values.reduce<Dec>((acc, value) => add(acc, dec(value)), dec("0"));
}

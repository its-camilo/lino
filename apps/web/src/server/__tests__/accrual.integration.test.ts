import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, bogotaDate, compoundDays } from "@lino/core";
import { accounts, auditLogs, cdts, createDb, createPool, type Db, type DbTransaction, users, withUserContext } from "@lino/db";
import { createAccount, updateAccount, updateManualBalance } from "../accounts";
import { ACCRUAL_TOOL, runAccrualJob } from "../accrual";
import { buildAnalysis } from "../analysis";
import { revertAuditEntry } from "../audit-revert";
import { ApiError } from "../errors";
import { buildOverview } from "../overview";
import { snapshotUser } from "../snapshots";
import { createTransaction } from "../transactions";

const DATABASE_URL = process.env.DATABASE_URL;
const APP_ROLE = "lino_test_app";
const RATE = "0.094";
const ACTOR = { actorType: "system" as const, actorLabel: "prueba" };

// Fechas relativas a hoy en Bogotá: las rutas de edición usan el reloj real.
const TODAY = bogotaDate(new Date().toISOString());
const ago = (days: number) => addDays(TODAY, -days);

describe.skipIf(!DATABASE_URL)("rendimientos diarios contra Postgres", () => {
  let db: Db;
  let pool: ReturnType<typeof createPool>;
  const userIds: string[] = [];

  function asUser<T>(userId: string, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return withUserContext(db, userId, async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.raw(APP_ROLE)}`);
      return fn(tx);
    });
  }

  async function newUser(): Promise<string> {
    const id = randomUUID();
    await db.insert(users).values({ id, name: "Usuario de prueba", email: `${id}@example.test` });
    userIds.push(id);
    return id;
  }

  async function newCajita(userId: string, ownBalance: string, annualRateEa: string | null): Promise<string> {
    const { result } = await asUser(userId, (tx) =>
      createAccount(tx, userId, {
        name: "Cajita de prueba",
        kind: "cajita",
        currency: "COP",
        ownBalance,
        annualRateEa,
        idempotencyKey: `caj-${randomUUID()}`,
      }, ACTOR),
    );
    return result.id;
  }

  async function newCdt(userId: string, parentId: string, principal: string, startDate: string, maturityDate: string): Promise<string> {
    const { result } = await asUser(userId, (tx) =>
      createAccount(tx, userId, {
        name: "CDT de prueba",
        kind: "cdt",
        currency: "COP",
        parentId,
        cdt: {
          principal,
          annualRateEa: RATE,
          termDays: 18,
          startDate,
          maturityDate,
          withholdingTaxRate: "0.04",
          status: "active",
        },
        idempotencyKey: `cdt-${randomUUID()}`,
      }, ACTOR),
    );
    return result.id;
  }

  // Fija la última fecha acumulada de las cuentas, como si el job hubiera corrido por última vez ese día.
  async function setLastAccrued(ids: string[], date: string): Promise<void> {
    await db.update(accounts).set({ lastAccruedOn: date }).where(inArray(accounts.id, ids));
  }

  async function balanceOf(id: string): Promise<string> {
    const [row] = await db.select({ ownBalance: accounts.ownBalance }).from(accounts).where(eq(accounts.id, id));
    return row!.ownBalance;
  }

  async function accrualEntries(entityId: string) {
    return db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.toolName, ACCRUAL_TOOL), eq(auditLogs.entityId, entityId)));
  }

  beforeAll(async () => {
    db = createDb(DATABASE_URL);
    pool = createPool(DATABASE_URL);
    await db.execute(
      sql`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lino_test_app') THEN CREATE ROLE lino_test_app NOLOGIN; END IF; END $$`,
    );
    await db.execute(sql`GRANT USAGE ON SCHEMA public TO lino_test_app`);
    await db.execute(sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lino_test_app`);
  });

  afterAll(async () => {
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
    await pool.end();
  });

  it("acumula los días saltados de una cajita y del CDT hasta su vencimiento, y no repite el día", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    // CDT de 18 días que venció hace 2 días: acumula solo hasta el día antes del vencimiento.
    const cdtId = await newCdt(userId, cajitaId, "1000000", ago(20), ago(2));
    await setLastAccrued([cajitaId, cdtId], ago(5));

    const first = await runAccrualJob(db, [userId], TODAY);
    expect(first).toEqual({ users: 1, accounts: 2, failed: 0 });

    // Cajita: 5 días (hace 4 a hoy). CDT: 3 días (hace 4, 3 y 2), el vencimiento de hace 2 también acumula.
    expect(await balanceOf(cajitaId)).toBe(compoundDays("1000000", RATE, 5).balance);
    expect(await balanceOf(cdtId)).toBe(compoundDays("1000000", RATE, 3).balance);

    const [cdtRow] = await db.select().from(cdts).where(eq(cdts.accountId, cdtId));
    expect(cdtRow!.status).toBe("matured");

    // Segunda corrida el mismo día: nada que acumular, ni saldo ni bitácora nueva.
    const balanceBefore = await balanceOf(cajitaId);
    const second = await runAccrualJob(db, [userId], TODAY);
    expect(second.accounts).toBe(0);
    expect(await balanceOf(cajitaId)).toBe(balanceBefore);
    expect(await accrualEntries(cajitaId)).toHaveLength(1);
    expect((await accrualEntries(cdtId))[0]!.actorType).toBe("system");
  });

  it("dos corridas simultáneas no duplican el rendimiento", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "500000", RATE);
    await setLastAccrued([cajitaId], ago(3));

    await Promise.all([runAccrualJob(db, [userId], TODAY), runAccrualJob(db, [userId], TODAY)]);

    expect(await balanceOf(cajitaId)).toBe(compoundDays("500000", RATE, 3).balance);
    expect(await accrualEntries(cajitaId)).toHaveLength(1);
  });

  it("una cuenta sin tasa no acumula y una cuenta fijada a mano queda con la fecha de hoy", async () => {
    const userId = await newUser();
    const sinTasa = await newCajita(userId, "1000000", null);
    const conTasa = await newCajita(userId, "1000000", RATE);
    await setLastAccrued([sinTasa, conTasa], ago(4));

    await runAccrualJob(db, [userId], TODAY);
    expect(await balanceOf(sinTasa)).toBe("1000000.0000");
    expect(Number(await balanceOf(conTasa))).toBeGreaterThan(1000000);

    // Un saldo absoluto fijado a mano ya incluye los rendimientos de hoy: no se vuelve a acumular.
    await asUser(userId, (tx) =>
      updateManualBalance(tx, userId, { accountId: conTasa, ownBalance: "2000000", idempotencyKey: `mb-${randomUUID()}` }, ACTOR),
    );
    const [row] = await db.select().from(accounts).where(eq(accounts.id, conTasa));
    expect(row!.lastAccruedOn).toBe(TODAY);
    const after = await runAccrualJob(db, [userId], TODAY);
    expect(after.accounts).toBe(0);
    expect(await balanceOf(conTasa)).toBe("2000000.0000");
  });

  it("revertir un rendimiento restaura saldo, fecha y estado del CDT", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    const cdtId = await newCdt(userId, cajitaId, "1000000", ago(20), ago(2));
    await setLastAccrued([cajitaId, cdtId], ago(5));
    await runAccrualJob(db, [userId], TODAY);

    const [entry] = await accrualEntries(cdtId);
    await asUser(userId, (tx) => revertAuditEntry(tx, userId, entry!.id, `rev-${randomUUID()}`, ACTOR));

    expect(await balanceOf(cdtId)).toBe("1000000.0000");
    const [row] = await db.select().from(accounts).where(eq(accounts.id, cdtId));
    expect(row!.lastAccruedOn).toBe(ago(5));
    const [cdtRow] = await db.select().from(cdts).where(eq(cdts.accountId, cdtId));
    expect(cdtRow!.status).toBe("active");

    // Tras revertir, el job vuelve a acumular y la clave de bitácora ya no choca.
    const rerun = await runAccrualJob(db, [userId], TODAY);
    expect(rerun.failed).toBe(0);
    expect(await balanceOf(cdtId)).toBe(compoundDays("1000000", RATE, 3).balance);
  });

  it("no revierte un rendimiento si la cuenta cambió después", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    await setLastAccrued([cajitaId], ago(3));
    await runAccrualJob(db, [userId], TODAY);
    const [entry] = await accrualEntries(cajitaId);

    await asUser(userId, (tx) =>
      updateManualBalance(tx, userId, { accountId: cajitaId, ownBalance: "1500000", idempotencyKey: `mb-${randomUUID()}` }, ACTOR),
    );

    await expect(
      asUser(userId, (tx) => revertAuditEntry(tx, userId, entry!.id, `rev-${randomUUID()}`, ACTOR)),
    ).rejects.toBeInstanceOf(ApiError);
    expect(await balanceOf(cajitaId)).toBe("1500000.0000");
  });

  it("editar la tasa o el nombre de un CDT conserva sus rendimientos", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "0", null);
    const cdtId = await newCdt(userId, cajitaId, "1000000", ago(20), ago(-30));
    await setLastAccrued([cdtId], ago(5));
    await runAccrualJob(db, [userId], TODAY);
    const accrued = await balanceOf(cdtId);
    expect(Number(accrued)).toBeGreaterThan(1000000);

    const [cdtRow] = await db.select().from(cdts).where(eq(cdts.accountId, cdtId));
    await asUser(userId, (tx) =>
      updateAccount(
        tx,
        userId,
        {
          id: cdtId,
          cdt: {
            principal: "1000000",
            annualRateEa: "0.11",
            termDays: cdtRow!.termDays,
            startDate: cdtRow!.startDate,
            maturityDate: cdtRow!.maturityDate,
            withholdingTaxRate: cdtRow!.withholdingTaxRate,
            status: "active",
          },
          idempotencyKey: `upd-${randomUUID()}`,
        },
        ACTOR,
      ),
    );

    expect(await balanceOf(cdtId)).toBe(accrued);
  });

  it("editar la tasa no acumula los días pendientes: el job diario los acumula después con la tasa vigente", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    await setLastAccrued([cajitaId], ago(3));

    await asUser(userId, (tx) =>
      updateAccount(tx, userId, { id: cajitaId, annualRateEa: "0.12", idempotencyKey: `rate-${randomUUID()}` }, ACTOR),
    );
    expect(await balanceOf(cajitaId)).toBe("1000000.0000");
    expect(await accrualEntries(cajitaId)).toHaveLength(0);
    const [row] = await db.select().from(accounts).where(eq(accounts.id, cajitaId));
    expect(row!.lastAccruedOn).toBe(ago(3));

    await runAccrualJob(db, [userId], TODAY);
    expect(await balanceOf(cajitaId)).toBe(compoundDays("1000000", "0.12", 3).balance);
  });

  it("desactivar y reactivar la tasa no acumula el periodo apagado", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    await setLastAccrued([cajitaId], ago(3));

    // Desactivar no acumula, y sin tasa el job no acumula después.
    await asUser(userId, (tx) =>
      updateAccount(tx, userId, { id: cajitaId, annualRateEa: null, idempotencyKey: `off-${randomUUID()}` }, ACTOR),
    );
    expect(await balanceOf(cajitaId)).toBe("1000000.0000");

    await setLastAccrued([cajitaId], ago(10));
    await runAccrualJob(db, [userId], TODAY);
    expect(await balanceOf(cajitaId)).toBe("1000000.0000");

    // Reactivar: arranca hoy, sin acumular los diez días apagados.
    await asUser(userId, (tx) =>
      updateAccount(tx, userId, { id: cajitaId, annualRateEa: RATE, idempotencyKey: `on-${randomUUID()}` }, ACTOR),
    );
    const [row] = await db.select().from(accounts).where(eq(accounts.id, cajitaId));
    expect(row!.lastAccruedOn).toBe(TODAY);
    const rerun = await runAccrualJob(db, [userId], TODAY);
    expect(rerun.accounts).toBe(0);
    expect(await balanceOf(cajitaId)).toBe("1000000.0000");
  });

  it("un fallo de un usuario no detiene a los demás", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    await setLastAccrued([cajitaId], ago(2));

    const result = await runAccrualJob(db, ["", userId], TODAY);
    expect(result.failed).toBe(1);
    expect(result.accounts).toBe(1);
    expect(await balanceOf(cajitaId)).toBe(compoundDays("1000000", RATE, 2).balance);
  });

  it("la previsión de Inicio incluye el crecimiento de la cajita", async () => {
    const userId = await newUser();
    await newCajita(userId, "1000000", RATE);

    const overview = await withUserContext(db, userId, (tx) =>
      buildOverview(tx, userId, { period: "1M" }, "COP", new Date().toISOString()),
    );
    expect(overview.forecast?.yieldGrowth?.balance).toBe("1000000.0000");
    expect(Number(overview.forecast?.yieldGrowth?.gain)).toBeGreaterThan(0);
  });

  it("la proyección anual de Análisis separa el resto del patrimonio de la cajita", async () => {
    const userId = await newUser();
    await newCajita(userId, "1000000", RATE);
    const { result: bank } = await asUser(userId, (tx) =>
      createAccount(tx, userId, { name: "Banco", kind: "bank", currency: "COP", ownBalance: "500000", idempotencyKey: `bank-${randomUUID()}` }, ACTOR),
    );
    expect(bank.id).toBeTruthy();
    for (const date of ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05"]) {
      await snapshotUser(db, userId, date);
    }

    const analysis = await withUserContext(db, userId, (tx) =>
      buildAnalysis(tx, userId, { period: "custom", from: "2027-03-01", to: "2027-03-10" }, "COP", "2027-03-10T15:00:00Z"),
    );
    // Sin historia: la variación del periodo existe, así que hay métricas.
    expect(analysis.metrics).not.toBeNull();
    const projection = analysis.metrics!.projection;
    // La cajita crece unos 94.000 en un año con su 9,4 % E.A. El resto (banco) no se suma dos veces.
    expect(Number(projection.yieldGain)).toBeGreaterThan(93_000);
    expect(Number(projection.yieldGain)).toBeLessThan(95_000);
    expect(Number(projection.projectedNetWorth)).toBeGreaterThan(1_500_000 + 93_000);
    expect(Number(projection.projectedNetWorth)).toBeLessThan(1_500_000 + 95_000 + 1);
    expect(analysis.forecast?.yieldGrowth?.balance).toBe("1000000.0000");
  });

  it("una transferencia de hoy a la cajita no cuenta como retiro del resto en la proyección de Análisis", async () => {
    const userId = await newUser();
    const cajitaId = await newCajita(userId, "1000000", RATE);
    const { result: bank } = await asUser(userId, (tx) =>
      createAccount(tx, userId, { name: "Banco", kind: "bank", currency: "COP", ownBalance: "500000", idempotencyKey: `bank-${randomUUID()}` }, ACTOR),
    );
    for (const date of ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05"]) {
      await snapshotUser(db, userId, date);
    }

    // Transferencia de 200.000 del banco a la cajita el 10 de marzo, el día en que termina el periodo.
    await asUser(userId, (tx) =>
      createTransaction(tx, userId, {
        idempotencyKey: `trf-${randomUUID()}`,
        type: "transfer",
        amount: "200000",
        currency: "COP",
        occurredAt: "2027-03-10T12:00:00-05:00",
        fromAccountId: bank.id,
        toAccountId: cajitaId,
      }),
    );

    const analysis = await withUserContext(db, userId, (tx) =>
      buildAnalysis(tx, userId, { period: "custom", from: "2027-03-01", to: "2027-03-10" }, "COP", "2027-03-10T15:00:00Z"),
    );
    // El resto (banco) pasa de 500.000 a 300.000 por la transferencia, pero no perdió nada: su rendimiento es cero.
    // Sin contar el flujo interno de la cajita, el resto caería cerca de un 40 % en un día.
    const rate = Number(analysis.metrics!.projection.ratePct);
    expect(Math.abs(rate)).toBeLessThan(1);
    expect(Number(analysis.metrics!.projection.yieldGain)).toBeGreaterThan(93_000);
  });
});

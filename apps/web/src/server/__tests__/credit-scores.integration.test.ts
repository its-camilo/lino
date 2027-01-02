import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLogs, createDb, createPool, creditScores, type Db, type DbTransaction, users, withUserContext } from "@lino/db";
import { deleteCreditScore, listCreditScores, upsertCreditScore } from "../credit-scores";
import { ApiError } from "../errors";

const DATABASE_URL = process.env.DATABASE_URL;
const APP_ROLE = "lino_test_app";
const ACTOR = { actorType: "system" as const, actorLabel: "prueba" };

describe.skipIf(!DATABASE_URL)("puntaje crediticio contra Postgres", () => {
  let db: Db;
  let pool: ReturnType<typeof createPool>;
  const userIds: string[] = [];

  // Todas las consultas van como el rol de la app, con RLS activo.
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

  it("registra, lista en orden cronológico y calcula el actual, el anterior y el cambio", async () => {
    const userId = await newUser();
    await asUser(userId, (tx) => upsertCreditScore(tx, userId, { score: 700, recordedOn: "2024-01-10", idempotencyKey: `s-${randomUUID()}` }, ACTOR));
    await asUser(userId, (tx) => upsertCreditScore(tx, userId, { score: 760, recordedOn: "2024-05-01", idempotencyKey: `s-${randomUUID()}` }, ACTOR));
    await asUser(userId, (tx) => upsertCreditScore(tx, userId, { score: 720, recordedOn: "2024-03-01", idempotencyKey: `s-${randomUUID()}` }, ACTOR));

    const summary = await asUser(userId, (tx) => listCreditScores(tx, userId));
    expect(summary.entries.map((entry) => entry.recordedOn)).toEqual(["2024-01-10", "2024-03-01", "2024-05-01"]);
    expect(summary.current?.score).toBe(760);
    expect(summary.previous?.score).toBe(720);
    expect(summary.change).toBe(40);
    expect(summary.entries[0]?.source).toBe("Bancolombia");
  });

  it("sin registros, el resumen no tiene actual ni cambio", async () => {
    const userId = await newUser();
    const summary = await asUser(userId, (tx) => listCreditScores(tx, userId));
    expect(summary).toEqual({ entries: [], current: null, previous: null, change: null });
  });

  it("editar cambia solo los campos enviados y deja el estado previo en la bitácora", async () => {
    const userId = await newUser();
    const created = await asUser(userId, (tx) =>
      upsertCreditScore(tx, userId, { score: 700, recordedOn: "2024-02-01", idempotencyKey: `s-${randomUUID()}` }, ACTOR),
    );
    const edited = await asUser(userId, (tx) =>
      upsertCreditScore(tx, userId, { id: created.result.id, score: 705, idempotencyKey: `s-${randomUUID()}` }, ACTOR),
    );
    expect(edited.result.score).toBe(705);
    expect(edited.result.recordedOn).toBe("2024-02-01");

    // La bitácora tiene el alta (sin estado previo) y la edición (con el puntaje anterior).
    const logs = await asUser(userId, (tx) =>
      tx.select().from(auditLogs).where(and(eq(auditLogs.userId, userId), eq(auditLogs.toolName, "credit_scores.upsert"), eq(auditLogs.entityId, created.result.id))),
    );
    const edition = logs.find((row) => row.beforeJson !== null);
    expect((edition?.beforeJson as { score: number } | undefined)?.score).toBe(700);
    expect(logs.filter((row) => row.beforeJson === null)).toHaveLength(1);
  });

  it("borrar quita la entrada y deja registro en la bitácora con entity_type credit_score", async () => {
    const userId = await newUser();
    const created = await asUser(userId, (tx) =>
      upsertCreditScore(tx, userId, { score: 650, recordedOn: "2024-04-01", idempotencyKey: `s-${randomUUID()}` }, ACTOR),
    );
    await asUser(userId, (tx) => deleteCreditScore(tx, userId, { id: created.result.id, idempotencyKey: `d-${randomUUID()}` }, ACTOR));

    expect(await asUser(userId, (tx) => listCreditScores(tx, userId))).toMatchObject({ entries: [] });
    const logs = await asUser(userId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.toolName, "credit_scores.delete")));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.entityType).toBe("credit_score");
  });

  it("un reintento con la misma clave no duplica la entrada", async () => {
    const userId = await newUser();
    const key = `s-${randomUUID()}`;
    const first = await asUser(userId, (tx) => upsertCreditScore(tx, userId, { score: 680, recordedOn: "2024-06-01", idempotencyKey: key }, ACTOR));
    const again = await asUser(userId, (tx) => upsertCreditScore(tx, userId, { score: 680, recordedOn: "2024-06-01", idempotencyKey: key }, ACTOR));
    expect(again.replayed).toBe(true);
    expect(again.result.id).toBe(first.result.id);
    expect(await asUser(userId, (tx) => tx.select().from(creditScores).where(eq(creditScores.userId, userId)))).toHaveLength(1);
  });

  it("una clave usada para otra herramienta responde 409", async () => {
    const userId = await newUser();
    const key = `s-${randomUUID()}`;
    await asUser(userId, (tx) => upsertCreditScore(tx, userId, { score: 600, recordedOn: "2024-07-01", idempotencyKey: key }, ACTOR));
    await expect(asUser(userId, (tx) => deleteCreditScore(tx, userId, { id: randomUUID(), idempotencyKey: key }, ACTOR))).rejects.toMatchObject({ status: 409 });
  });

  it("aislamiento: otro usuario no ve, no edita y no borra los puntajes ajenos", async () => {
    const owner = await newUser();
    const other = await newUser();
    const created = await asUser(owner, (tx) =>
      upsertCreditScore(tx, owner, { score: 710, recordedOn: "2024-08-01", idempotencyKey: `s-${randomUUID()}` }, ACTOR),
    );
    const id = created.result.id;

    expect(await asUser(other, (tx) => listCreditScores(tx, other))).toMatchObject({ entries: [] });
    // Con RLS, la fila ajena no aparece: el servicio responde 404 y no escribe nada.
    await expect(asUser(other, (tx) => upsertCreditScore(tx, other, { id, score: 1, idempotencyKey: `x-${randomUUID()}` }, ACTOR))).rejects.toBeInstanceOf(ApiError);
    await expect(asUser(other, (tx) => deleteCreditScore(tx, other, { id, idempotencyKey: `x-${randomUUID()}` }, ACTOR))).rejects.toMatchObject({ status: 404 });

    const still = await asUser(owner, (tx) => tx.select().from(creditScores).where(eq(creditScores.id, id)));
    expect(still).toHaveLength(1);
    expect(still[0]?.score).toBe(710);
  });
});

import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createPool, type Db, type DbTransaction, users, withUserContext } from "@lino/db";
import { buildAccountsResponse, createAccount, listActiveAccounts, reorderAccounts } from "../accounts";
import { planSectionMove } from "../../modules/cuentas/section-order";

const DATABASE_URL = process.env.DATABASE_URL;
const APP_ROLE = "lino_test_app";
const ACTOR = { actorType: "system" as const, actorLabel: "prueba" };

describe.skipIf(!DATABASE_URL)("créditos y orden por sección contra Postgres", () => {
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

  async function add(userId: string, input: Parameters<typeof createAccount>[2]): Promise<string> {
    const { result } = await asUser(userId, (tx) => createAccount(tx, userId, input, ACTOR));
    return result.id;
  }

  // Nombres de la respuesta de cuentas, en el orden que muestra la app.
  async function response(userId: string) {
    return asUser(userId, async (tx) => buildAccountsResponse(await listActiveAccounts(tx, userId), [], "COP"));
  }

  // Aplica el plan de una sección (como hace la UI) y devuelve el nivel tal como quedó en la base.
  async function moveInSection(userId: string, id: string, direction: -1 | 1) {
    const current = await response(userId);
    const plan = planSectionMove(current.accounts, id, direction);
    if (!plan) throw new Error("La cuenta no puede moverse en su sección");
    await asUser(userId, (tx) => reorderAccounts(tx, userId, { ...plan, idempotencyKey: `ord-${randomUUID()}` }, ACTOR));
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

  it("la sección Créditos incluye tarjetas y préstamos de cualquier nivel, sin duplicarlos en el árbol de activos", async () => {
    const userId = await newUser();
    const bank = await add(userId, { name: "Banco", kind: "bank", currency: "COP", idempotencyKey: `k-${randomUUID()}` });
    await add(userId, { name: "Visa", kind: "credit_card", currency: "COP", parentId: bank, creditLimit: "1000000", currentDebt: "250000", idempotencyKey: `k-${randomUUID()}` });
    await add(userId, { name: "Préstamo", kind: "loan", currency: "COP", currentDebt: "900000", idempotencyKey: `k-${randomUUID()}` });

    const { credits, roots } = await response(userId);
    expect(credits.products.map((p) => p.name)).toEqual(["Visa", "Préstamo"]);
    expect(credits.totals).toEqual({ creditLimit: "1000000.0000", currentDebt: "1150000.0000", available: "750000.0000" });
    expect(roots[0]?.children.map((child) => child.name)).toEqual(["Visa"]);
  });

  it("reordenar la sección de créditos deja el orden de los activos como estaba", async () => {
    const userId = await newUser();
    await add(userId, { name: "Banco", kind: "bank", currency: "COP", idempotencyKey: `k-${randomUUID()}` });
    await add(userId, { name: "Amex", kind: "credit_card", currency: "COP", creditLimit: "500000", currentDebt: "0", idempotencyKey: `k-${randomUUID()}` });
    await add(userId, { name: "Efectivo", kind: "cash", currency: "COP", idempotencyKey: `k-${randomUUID()}` });
    const prestamo = await add(userId, { name: "Préstamo", kind: "loan", currency: "COP", currentDebt: "10", idempotencyKey: `k-${randomUUID()}` });

    // Créditos de la raíz: Amex y Préstamo. Los activos: Banco y Efectivo.
    await moveInSection(userId, prestamo, -1);

    const { roots } = await response(userId);
    // Préstamo pasa delante de Amex; Banco y Efectivo conservan su orden relativo.
    expect(roots.map((root) => root.name)).toEqual(["Banco", "Préstamo", "Efectivo", "Amex"]);
  });

  it("un crédito que no es raíz se reordena con sus hermanas del mismo padre", async () => {
    const userId = await newUser();
    const banco = await add(userId, { name: "Banco", kind: "bank", currency: "COP", idempotencyKey: `k-${randomUUID()}` });
    await add(userId, { name: "Caja", kind: "cajita", currency: "COP", parentId: banco, idempotencyKey: `k-${randomUUID()}` });
    await add(userId, { name: "Visa", kind: "credit_card", currency: "COP", parentId: banco, creditLimit: "100", currentDebt: "0", idempotencyKey: `k-${randomUUID()}` });
    const mastercard = await add(userId, { name: "Mastercard", kind: "credit_card", currency: "COP", parentId: banco, creditLimit: "200", currentDebt: "0", idempotencyKey: `k-${randomUUID()}` });

    await moveInSection(userId, mastercard, -1);

    const { roots } = await response(userId);
    const children = roots[0]?.children.map((child) => child.name) ?? [];
    // Mastercard sube entre los créditos (Visa ↔ Mastercard). La cajita no cambia de posición.
    expect(children).toEqual(["Caja", "Mastercard", "Visa"]);
  });

  it("la respuesta de otro usuario no incluye los créditos ajenos", async () => {
    const owner = await newUser();
    const other = await newUser();
    await add(owner, { name: "Visa ajena", kind: "credit_card", currency: "COP", creditLimit: "100", currentDebt: "0", idempotencyKey: `k-${randomUUID()}` });

    const view = await response(other);
    expect(view.credits.products).toEqual([]);
    expect(view.accounts).toEqual([]);
  });
});

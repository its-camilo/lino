import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accounts, createDb, createPool, type Db, type DbTransaction, users, withUserContext } from "@lino/db";
import { archiveAccount, buildAccountsResponse, createAccount, listActiveAccounts, reorderAccounts, updateAccount } from "../accounts";
import { revertAuditEntry } from "../audit-revert";
import { ApiError } from "../errors";

const DATABASE_URL = process.env.DATABASE_URL;
const APP_ROLE = "lino_test_app";
const ACTOR = { actorType: "system" as const, actorLabel: "prueba" };

describe.skipIf(!DATABASE_URL)("orden de cuentas contra Postgres", () => {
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

  async function newAccount(userId: string, name: string, parentId: string | null = null): Promise<string> {
    const { result } = await asUser(userId, (tx) =>
      createAccount(tx, userId, { name, kind: "bank", currency: "COP", parentId, idempotencyKey: `cta-${randomUUID()}` }, ACTOR),
    );
    return result.id;
  }

  // Nombres de un nivel en el orden que muestra la app (listActiveAccounts).
  async function levelNames(userId: string, parentId: string | null): Promise<string[]> {
    const { rows } = await asUser(userId, (tx) => listActiveAccounts(tx, userId));
    return rows.filter((row) => row.parentId === parentId).map((row) => row.name);
  }

  async function reorder(userId: string, parentId: string | null, accountIds: string[], key = `ord-${randomUUID()}`) {
    return asUser(userId, (tx) => reorderAccounts(tx, userId, { parentId, accountIds, idempotencyKey: key }, ACTOR));
  }

  // Ninguna cuenta ocupa la misma posición que otra hermana. Con el trigger y la reordenación, debe cumplirse siempre.
  async function assertUniquePositions(userId: string): Promise<void> {
    const rows = await asUser(userId, (tx) =>
      tx.select({ parentId: accounts.parentId, sortOrder: accounts.sortOrder }).from(accounts).where(eq(accounts.userId, userId)),
    );
    const seen = new Set<string>();
    for (const row of rows) {
      const key = `${row.parentId ?? "raiz"}:${row.sortOrder}`;
      expect(seen.has(key), `posición repetida ${key}`).toBe(false);
      seen.add(key);
    }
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

  it("una cuenta nueva va al final de las raíces y de las hermanas de su padre, sin contar a otros usuarios", async () => {
    const userId = await newUser();
    const other = await newUser();
    await newAccount(other, "Ajena 1");
    await newAccount(other, "Ajena 2");

    const a = await newAccount(userId, "A");
    await newAccount(userId, "B");
    await newAccount(userId, "C1", a);
    await newAccount(userId, "C2", a);
    await newAccount(userId, "Nueva raíz");

    expect(await levelNames(userId, null)).toEqual(["A", "B", "Nueva raíz"]);
    expect(await levelNames(userId, a)).toEqual(["C1", "C2"]);
    await assertUniquePositions(userId);
  });

  it("altas simultáneas bajo el mismo padre no repiten posición", async () => {
    const userId = await newUser();
    const parent = await newAccount(userId, "Padre");
    // Varias transacciones a la vez: el candado por usuario del trigger serializa el cálculo del final.
    await Promise.all(Array.from({ length: 8 }, (_, i) => newAccount(userId, `Hija ${i}`, parent)));

    expect(await levelNames(userId, parent)).toHaveLength(8);
    await assertUniquePositions(userId);
  });

  it("una cuenta que cambia de padre pasa al final del nuevo nivel", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const c1 = await newAccount(userId, "C1", a);
    await newAccount(userId, "C2", a);
    await newAccount(userId, "D1", b);

    await asUser(userId, (tx) =>
      updateAccount(tx, userId, { id: c1, parentId: b, idempotencyKey: `mv-${randomUUID()}` }, ACTOR),
    );

    expect(await levelNames(userId, b)).toEqual(["D1", "C1"]);
    expect(await levelNames(userId, a)).toEqual(["C2"]);
    await assertUniquePositions(userId);
  });

  it("desarchivar (revertir un archivado) deja la cuenta al final de su nivel", async () => {
    const userId = await newUser();
    await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const archived = await asUser(userId, (tx) => archiveAccount(tx, userId, b, `arc-${randomUUID()}`, ACTOR));
    await newAccount(userId, "E");
    expect(await levelNames(userId, null)).toEqual(["A", "E"]);

    await asUser(userId, (tx) => revertAuditEntry(tx, userId, archived.auditLogId, `rev-${randomUUID()}`, ACTOR));

    expect(await levelNames(userId, null)).toEqual(["A", "E", "B"]);
    await assertUniquePositions(userId);
  });

  it("reordena raíces y subcuentas, solo entre hermanas", async () => {
    const userId = await newUser();
    const ids = new Map<string, string>();
    ids.set("A", await newAccount(userId, "A"));
    ids.set("B", await newAccount(userId, "B"));
    ids.set("C", await newAccount(userId, "C"));
    ids.set("C1", await newAccount(userId, "C1", ids.get("A")));
    ids.set("C2", await newAccount(userId, "C2", ids.get("A")));

    await reorder(userId, null, [ids.get("C")!, ids.get("A")!, ids.get("B")!]);
    await reorder(userId, ids.get("A")!, [ids.get("C2")!, ids.get("C1")!]);

    expect(await levelNames(userId, null)).toEqual(["C", "A", "B"]);
    expect(await levelNames(userId, ids.get("A")!)).toEqual(["C2", "C1"]);
    await assertUniquePositions(userId);

    // La lista plana y el árbol que ve la app siguen el mismo orden.
    const response = await asUser(userId, async (tx) =>
      buildAccountsResponse(await listActiveAccounts(tx, userId), [], "COP"),
    );
    expect(response.roots.map((root) => root.name)).toEqual(["C", "A", "B"]);
    expect(response.roots[1]?.children.map((child) => child.name)).toEqual(["C2", "C1"]);
  });

  it("rechaza listas incompletas, repetidas, ajenas o de otro nivel, y no cambia nada", async () => {
    const userId = await newUser();
    const other = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const c1 = await newAccount(userId, "C1", a);
    const foreign = await newAccount(other, "Ajena");
    const before = await levelNames(userId, null);

    await expect(reorder(userId, null, [a])).rejects.toBeInstanceOf(ApiError);
    await expect(reorder(userId, null, [a, a])).rejects.toBeInstanceOf(ApiError);
    await expect(reorder(userId, null, [a, b, foreign])).rejects.toBeInstanceOf(ApiError);
    // Una subcuenta no es una raíz: su id no puede aparecer en el nivel raíz.
    await expect(reorder(userId, null, [a, b, c1])).rejects.toBeInstanceOf(ApiError);
    // Un padre de otro usuario se trata como inexistente.
    await expect(reorder(userId, foreign, [])).rejects.toBeInstanceOf(ApiError);

    expect(await levelNames(userId, null)).toEqual(before);
    await assertUniquePositions(userId);
  });

  it("rechaza reordenar el nivel de un padre archivado", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    await asUser(userId, (tx) => archiveAccount(tx, userId, a, `arc-${randomUUID()}`, ACTOR));

    await expect(reorder(userId, a, [])).rejects.toBeInstanceOf(ApiError);
  });

  it("reordena cuentas sincronizadas; el orden elegido se conserva al sincronizar de nuevo", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    // Cuenta sincronizada como la crea la integración: el trigger le asigna el final del nivel.
    const [synced] = await asUser(userId, (tx) =>
      tx
        .insert(accounts)
        .values({ userId, name: "Portafolio IBKR", kind: "portfolio", syncSource: "ibkr", externalRef: `U-${randomUUID()}` })
        .returning({ id: accounts.id }),
    );
    expect(synced).toBeDefined();
    expect(await levelNames(userId, null)).toEqual(["A", "B", "Portafolio IBKR"]);

    await reorder(userId, null, [synced!.id, b, a]);
    expect(await levelNames(userId, null)).toEqual(["Portafolio IBKR", "B", "A"]);

    // Una edición normal de una cuenta (p. ej. su nombre) no cambia su posición.
    await asUser(userId, (tx) => updateAccount(tx, userId, { id: b, name: "B2", idempotencyKey: `ren-${randomUUID()}` }, ACTOR));
    expect(await levelNames(userId, null)).toEqual(["Portafolio IBKR", "B2", "A"]);
  });

  it("con la misma clave no se reordena dos veces", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const key = `ord-${randomUUID()}`;

    const first = await reorder(userId, null, [b, a], key);
    const replay = await reorder(userId, null, [a, b], key);

    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(await levelNames(userId, null)).toEqual(["B", "A"]);
  });

  it("revertir un reordenamiento devuelve el orden anterior de ese nivel", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const c = await newAccount(userId, "C");
    const moved = await reorder(userId, null, [c, a, b]);

    await asUser(userId, (tx) => revertAuditEntry(tx, userId, moved.auditLogId, `rev-${randomUUID()}`, ACTOR));

    expect(await levelNames(userId, null)).toEqual(["A", "B", "C"]);
    await assertUniquePositions(userId);
  });

  it("revertir un reordenamiento viejo no pisa un orden posterior", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const first = await reorder(userId, null, [b, a]);
    await reorder(userId, null, [a, b]);

    await expect(
      asUser(userId, (tx) => revertAuditEntry(tx, userId, first.auditLogId, `rev-${randomUUID()}`, ACTOR)),
    ).rejects.toMatchObject({ status: 409 });

    expect(await levelNames(userId, null)).toEqual(["A", "B"]);
  });

  it("revertir un cambio de padre no deja posiciones repetidas en ningún nivel", async () => {
    const userId = await newUser();
    const a = await newAccount(userId, "A");
    const b = await newAccount(userId, "B");
    const c1 = await newAccount(userId, "C1", a);
    await newAccount(userId, "C2", a);
    await reorder(userId, null, [b, a]);

    const moved = await asUser(userId, (tx) =>
      updateAccount(tx, userId, { id: c1, parentId: null, idempotencyKey: `mv-${randomUUID()}` }, ACTOR),
    );
    expect(await levelNames(userId, null)).toEqual(["B", "A", "C1"]);

    await asUser(userId, (tx) => revertAuditEntry(tx, userId, moved.auditLogId, `rev-${randomUUID()}`, ACTOR));

    expect(await levelNames(userId, a)).toEqual(["C2", "C1"]);
    expect(await levelNames(userId, null)).toEqual(["B", "A"]);
    await assertUniquePositions(userId);
  });
});

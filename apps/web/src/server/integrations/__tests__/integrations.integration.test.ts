import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateAccountInput, McpScope } from "@lino/contracts";
import { bogotaDate } from "@lino/core";
import {
  accountHoldings,
  accounts,
  assetPrices,
  auditLogs,
  createDb,
  createPool,
  dailyAccountSnapshots,
  dailySnapshots,
  type Db,
  type DbTransaction,
  integrationCredentials,
  userSettings,
  fxRates,
  users,
  withUserContext,
} from "@lino/db";
import { archiveAccount, createAccount, updateCardDebt, updateManualBalance, upsertAccountMcp } from "../../accounts";
import { ApiError } from "../../errors";
import { runMcpTool } from "../../mcp/run-tool";
import { enabledMcpTools, findEnabledWriteTool } from "../../mcp/registry";
import { approveAnyPendingWrite } from "../../pending-writes";
import { runNightlyJob } from "../../jobs/nightly";
import { createTransaction } from "../../transactions";
import {
  deleteIntegration,
  listIntegrationStatus,
  listSyncedAccounts,
  previewIntegration,
  renameSyncedAccount,
  saveIntegration,
  syncIntegration,
  UI_ACTOR,
} from "../service";
import { toIntegrationPreview } from "../preview";
import { ProviderError, type ProviderSnapshot } from "../types";
import { createFakeFetch, type FakeOptions, FLEX_REFERENCE_XML, READ_ONLY_RESTRICTIONS, SYNTHETIC_FLEX_XML } from "./fixtures";

const DATABASE_URL = process.env.DATABASE_URL;
const APP_ROLE = "lino_test_app";
const ENV_ON = { MODULE_INTEGRACIONES: "true" };
const TODAY = "2026-12-30";
// Día lejano con su propia tasa USD/COP: los snapshots de estas pruebas no afectan a otras suites
// ni dependen de la TRM. La base de prueba es compartida y su rol es superusuario (sin RLS).
const SNAPSHOT_DAY = "2031-01-15";

// Claves sintéticas. No son credenciales reales.
// Las claves de Binance usan wallet: "denied" para leer por el respaldo, que tiene estos mismos saldos sintéticos.
const BINANCE_KEY = "clave-sintetica-binance-0001";
const BINANCE_SECRET = "secreto-sintetico-binance-0001";
const BAD_KEY = "clave-sintetica-revocada-0002";
const IBKR_TOKEN = "token-sintetico-ibkr-9876";

const key = () => randomUUID();
const CALLER = (userId: string) => ({
  userId,
  tokenId: null,
  label: "Agente de prueba",
  scopes: ["lino:read", "lino:write"] as McpScope[],
});

describe.skipIf(!DATABASE_URL)("integraciones de solo lectura contra Postgres", () => {
  let db: Db;
  // Mismo esquema, con el rol de la aplicación: RLS aplica como en producción.
  let appDb: Db;
  let pool: ReturnType<typeof createPool>;
  const userIds: string[] = [];
  let previousKey: string | undefined;

  beforeAll(async () => {
    previousKey = process.env.ENCRYPTION_MASTER_KEY;
    // Clave aleatoria solo para esta suite.
    process.env.ENCRYPTION_MASTER_KEY = randomBytes(32).toString("base64");
    db = createDb(DATABASE_URL);
    appDb = createDb(DATABASE_URL, { options: `-c role=${APP_ROLE}` });
    pool = createPool(DATABASE_URL);
    try {
      await db.execute(sql`CREATE ROLE ${sql.raw(APP_ROLE)} NOLOGIN`);
    } catch {
      // Ya existe por otra suite.
    }
    await db.execute(sql`GRANT USAGE ON SCHEMA public TO ${sql.raw(APP_ROLE)}`);
    await db.execute(sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${sql.raw(APP_ROLE)}`);
  });

  afterAll(async () => {
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
    await pool.end();
    vi.unstubAllGlobals();
    if (previousKey === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
    else process.env.ENCRYPTION_MASTER_KEY = previousKey;
  });

  // Cada prueba instala su fetch simulado. Si algo intenta salir a la red, falla aquí.
  beforeEach(() => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("Las pruebas no llaman a la red: falta un fetch simulado")));
  });

  async function seedRate(): Promise<void> {
    await db
      .insert(fxRates)
      .values({ date: SNAPSHOT_DAY, baseCurrency: "USD", quoteCurrency: "COP", rate: "4000", source: "prueba" })
      .onConflictDoNothing();
  }

  async function newUser(aiConfirmWrites = true): Promise<string> {
    const id = randomUUID();
    await db.insert(users).values({ id, name: "Usuario de prueba", email: `${id}@example.test` });
    await db.insert(userSettings).values({ userId: id, displayName: "Prueba", aiConfirmWrites });
    userIds.push(id);
    return id;
  }

  // Ejecuta como el rol sin privilegios de la aplicación, para que RLS aplique de verdad.
  function asUser<T>(userId: string, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return withUserContext(db, userId, async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.raw(APP_ROLE)}`);
      return fn(tx);
    });
  }

  // El fetch simulado lee `options` en cada llamada: cambiar el objeto cambia las respuestas.
  function useFakes(options: FakeOptions) {
    const fake = createFakeFetch(options);
    vi.stubGlobal("fetch", fake);
    return fake;
  }

  function saveBinance(userId: string, apiKey = BINANCE_KEY) {
    return saveIntegration(db, userId, { provider: "binance", body: { apiKey, apiSecret: BINANCE_SECRET, idempotencyKey: key() } }, UI_ACTOR);
  }

  function syncedAccounts(userId: string, provider: "binance" | "ibkr") {
    return withUserContext(db, userId, (tx) =>
      tx.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.syncSource, provider))),
    );
  }

  // Lecturas acotadas al usuario. La suite usa un rol superusuario, así que RLS no filtra aquí.
  function credsOf(userId: string) {
    return withUserContext(db, userId, (tx) => tx.select().from(integrationCredentials).where(eq(integrationCredentials.userId, userId)));
  }

  function holdingsOf(userId: string) {
    return withUserContext(db, userId, (tx) => tx.select().from(accountHoldings).where(eq(accountHoldings.userId, userId)));
  }

  function auditOf(userId: string, toolName: string) {
    return withUserContext(db, userId, (tx) =>
      tx.select().from(auditLogs).where(and(eq(auditLogs.userId, userId), eq(auditLogs.toolName, toolName))),
    );
  }

  async function seedManual(userId: string, input: Partial<CreateAccountInput> = {}): Promise<string> {
    const { result } = await withUserContext(db, userId, (tx) =>
      createAccount(tx, userId, { name: "Caja", kind: "cash", currency: "COP", ownBalance: "100", idempotencyKey: key(), ...input }),
    );
    return result.id;
  }

  // ---------- Guardar credenciales ----------

  it("guarda Binance cifrado: la base y el estado no muestran la clave ni el secreto", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });

    const { result } = await saveBinance(userId);
    expect(result).toMatchObject({ provider: "binance", configured: true, keyHint: BINANCE_KEY.slice(-4), status: "ok" });

    const [row] = await db.select().from(integrationCredentials).where(eq(integrationCredentials.userId, userId));
    expect(row?.encryptedPayload).toBeTruthy();
    expect(row?.encryptedPayload).not.toContain(BINANCE_SECRET);
    expect(row?.encryptedPayload).not.toContain(BINANCE_KEY);

    const json = JSON.stringify(await listIntegrationStatus(db, userId));
    expect(json).not.toContain(BINANCE_KEY);
    expect(json).not.toContain(BINANCE_SECRET);

    const logs = await withUserContext(db, userId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.userId, userId)));
    const logJson = JSON.stringify(logs);
    expect(logJson).toContain("integrations.save");
    expect(logJson).not.toContain(BINANCE_KEY);
    expect(logJson).not.toContain(BINANCE_SECRET);
  });

  it("rechaza una clave con retiros y no guarda nada", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: { ...READ_ONLY_RESTRICTIONS, enableWithdrawals: true } } } });

    await expect(saveBinance(userId)).rejects.toThrow(/retiros/);
    const rows = await credsOf(userId);
    expect(rows).toHaveLength(0);
  });

  it("un reintento con la misma clave de idempotencia no vuelve a verificar con Binance", async () => {
    const userId = await newUser();
    const fake = useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    const body = { apiKey: BINANCE_KEY, apiSecret: BINANCE_SECRET, idempotencyKey: key() };

    await saveIntegration(db, userId, { provider: "binance", body }, UI_ACTOR);
    const callsAfterFirst = fake.calls.length;
    const second = await saveIntegration(db, userId, { provider: "binance", body }, UI_ACTOR);

    expect(second.replayed).toBe(true);
    expect(fake.calls.length).toBe(callsAfterFirst);
  });

  it("IBKR: un token que vence en 10 días aparece como próximo a vencer", async () => {
    const userId = await newUser();
    useFakes({});
    const today = bogotaDate(new Date().toISOString());
    const soon = new Date(Date.parse(`${today}T12:00:00Z`) + 10 * 86_400_000).toISOString().slice(0, 10);

    const { result } = await saveIntegration(
      db,
      userId,
      { provider: "ibkr", body: { token: IBKR_TOKEN, queryId: "1234567", expiresAt: soon, idempotencyKey: key() } },
      UI_ACTOR,
    );
    expect(result).toMatchObject({ provider: "ibkr", keyHint: IBKR_TOKEN.slice(-4), expiresAt: soon, expiresSoon: true });
  });

  // ---------- Sincronizar ----------

  it("sincroniza Binance: raíz, billeteras, holdings, precios y bitácora", async () => {
    const userId = await newUser();
    // Con moneda nativa USD, el valor nativo es el valor USD y no hace falta tasa de cambio.
    await db.update(userSettings).set({ nativeCurrency: "USD" }).where(eq(userSettings.userId, userId));
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    const { result, replayed } = await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    expect(replayed).toBe(false);
    expect(result).toMatchObject({ provider: "binance", accounts: 1, holdings: 7, archivedAccounts: 0 });
    expect(result.warnings.join(" ")).toContain("NOPRICE");

    // Una sola cuenta "Binance", sin subcuentas por billetera.
    const rows = await syncedAccounts(userId, "binance");
    expect(rows).toHaveLength(1);
    const [root] = rows;
    expect(root).toMatchObject({ name: "Binance", kind: "crypto", currency: "USD", externalRef: "binance", parentId: null, ownBalance: "68850.0000" });

    const holdings = await withUserContext(db, userId, (tx) =>
      tx.select().from(accountHoldings).where(eq(accountHoldings.accountId, root?.id ?? "")),
    );
    // BTC suma Spot (1.0) y Earn (0.1): 1.1 * 60000 USD.
    expect(holdings.find((h) => h.assetSymbol === "BTC")).toMatchObject({
      quantity: "1.1000000000",
      priceUsd: "60000.0000000000",
      valueUsd: "66000.0000",
      valueNative: "66000.0000",
      source: "binance",
    });
    expect(holdings.find((h) => h.assetSymbol === "NOPRICE")?.valueUsd).toBeNull();

    const [price] = await db.select().from(assetPrices).where(eq(assetPrices.assetSymbol, "BTC"));
    expect(price).toMatchObject({ quoteCurrency: "USD", source: "binance" });

    const [cred] = await credsOf(userId);
    expect(cred).toMatchObject({ status: "ok", lastError: null });
    expect(cred?.lastSyncAt).toBeInstanceOf(Date);

    const logs = await auditOf(userId, "integrations.sync.binance");
    expect(logs).toHaveLength(1);
    expect(logs[0]?.actorType).toBe("ui");
  });

  it("valor nativo null si no hay tasa de cambio hacia la moneda del usuario", async () => {
    const userId = await newUser(); // moneda nativa COP por defecto; la base de prueba no tiene tasas
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    const [root] = await syncedAccounts(userId, "binance");
    const holdings = await withUserContext(db, userId, (tx) => tx.select().from(accountHoldings).where(eq(accountHoldings.accountId, root?.id ?? "")));
    expect(holdings.find((h) => h.assetSymbol === "BTC")).toMatchObject({ valueUsd: "66000.0000", valueNative: null });
  });

  it("dos sincronizaciones con claves distintas no duplican cuentas ni holdings", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    const second = await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    expect(second.replayed).toBe(false);

    expect(await syncedAccounts(userId, "binance")).toHaveLength(1);
    const holdings = await holdingsOf(userId);
    expect(holdings).toHaveLength(7);
  });

  it("con la misma clave devuelve el resultado guardado y no vuelve a llamar a la API", async () => {
    const userId = await newUser();
    const fake = useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    const idempotencyKey = key();

    await syncIntegration(db, userId, "binance", idempotencyKey, UI_ACTOR);
    const calls = fake.calls.length;
    const replay = await syncIntegration(db, userId, "binance", idempotencyKey, UI_ACTOR);

    expect(replay.replayed).toBe(true);
    expect(fake.calls.length).toBe(calls);
  });

  it("una billetera sin permiso no entra en el total y avisa; la cuenta sigue activa", async () => {
    const userId = await newUser();
    const binance: FakeOptions["binance"] = { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } };
    useFakes({ binance });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    // Sin wallet/balance, la lectura cae al respaldo por billetera: Funding y Earn se omiten con aviso.
    binance[BINANCE_KEY] = { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied", funding: "denied", earn: "denied" };
    const denied = await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    expect(denied.result.archivedAccounts).toBe(0);
    expect(denied.result.warnings.join(" ")).toMatch(/Funding/);
    expect(denied.result.warnings.join(" ")).toMatch(/Earn/);

    const [root] = await syncedAccounts(userId, "binance");
    // Solo Spot: 60000 + 100 + 600 (ALT). Sin Funding ni Earn.
    expect(root).toMatchObject({ ownBalance: "60700.0000", archivedAt: null });
  });

  it("una cuenta sin saldo queda en cero y activa: Binance no se archiva por estar vacía", async () => {
    const userId = await newUser();
    const binance: FakeOptions["binance"] = { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } };
    useFakes({ binance });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    binance[BINANCE_KEY] = { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied", spot: [], funding: "denied", earn: "denied" };
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    const [root] = await syncedAccounts(userId, "binance");
    expect(root).toMatchObject({ ownBalance: "0.0000", archivedAt: null });
    expect(await holdingsOf(userId)).toHaveLength(0);
  });

  it("subcuentas binance:spot y binance:funding de versiones previas se archivan, una sola vez", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    const [root] = await syncedAccounts(userId, "binance");

    // Filas que dejó la versión anterior: una subcuenta por billetera con su holding.
    for (const externalRef of ["binance:spot", "binance:funding"]) {
      const [legacy] = await db
        .insert(accounts)
        .values({
          userId,
          parentId: root?.id,
          name: externalRef === "binance:spot" ? "Binance Spot" : "Binance Funding",
          kind: "crypto",
          currency: "USD",
          ownBalance: "100",
          syncSource: "binance",
          externalRef,
        })
        .returning();
      await db.insert(accountHoldings).values({ userId, accountId: legacy?.id ?? "", assetSymbol: "BTC", quantity: "0.1", source: "binance" });
    }

    const first = await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    expect(first.result.archivedAccounts).toBe(2);

    const rows = await syncedAccounts(userId, "binance");
    const legacyRows = rows.filter((r) => r.externalRef !== "binance");
    expect(legacyRows).toHaveLength(2);
    expect(legacyRows.every((r) => r.archivedAt !== null && r.ownBalance === "0.0000")).toBe(true);
    expect(await holdingsOf(userId)).toHaveLength(7);

    // Otra sincronización no vuelve a contar las archivadas.
    const second = await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
    expect(second.result.archivedAccounts).toBe(0);
  });

  it("IBKR: crea una cuenta por portafolio y archiva la que sale del reporte", async () => {
    const userId = await newUser();
    useFakes({ ibkrStatements: [SYNTHETIC_FLEX_XML] });
    await saveIntegration(
      db,
      userId,
      { provider: "ibkr", body: { token: IBKR_TOKEN, queryId: "1234567", expiresAt: null, idempotencyKey: key() } },
      UI_ACTOR,
    );

    const first = await syncIntegration(db, userId, "ibkr", key(), UI_ACTOR);
    // La raíz más dos portafolios.
    expect(first.result.accounts).toBe(3);
    const rows = await syncedAccounts(userId, "ibkr");
    expect(rows.map((r) => r.externalRef).sort()).toEqual(["ibkr", "ibkr:U1000001", "ibkr:U1000002"]);
    expect(rows.find((r) => r.externalRef === "ibkr")).toMatchObject({ kind: "broker", ownBalance: "0.0000", parentId: null });
    expect(rows.find((r) => r.externalRef === "ibkr:U1000001")).toMatchObject({
      name: "Largo plazo",
      kind: "portfolio",
      currency: "USD",
      ownBalance: "10700.0000",
    });
    expect(rows.find((r) => r.externalRef === "ibkr:U1000002")).toMatchObject({ name: "IBKR U1000002" });

    // El reporte ya solo trae la primera cuenta.
    const onlyFirst = SYNTHETIC_FLEX_XML.replace(/<FlexStatement accountId="U1000002"[\s\S]*<\/FlexStatement>/, "").replace(
      'count="2"',
      'count="1"',
    );
    // Un fetch nuevo: el simulado copia los reportes al crearse.
    useFakes({ ibkrStatements: [onlyFirst] });
    const second = await syncIntegration(db, userId, "ibkr", key(), UI_ACTOR);
    expect(second.result.archivedAccounts).toBe(1);

    const gone = (await syncedAccounts(userId, "ibkr")).find((r) => r.externalRef === "ibkr:U1000002");
    expect(gone?.archivedAt).not.toBeNull();
    expect(gone?.ownBalance).toBe("0.0000");
  });

  it("una clave de idempotencia usada para Binance no devuelve el resultado de IBKR", async () => {
    const userId = await newUser();
    useFakes({
      binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } },
      ibkrStatements: [SYNTHETIC_FLEX_XML],
    });
    await saveBinance(userId);
    await saveIntegration(
      db,
      userId,
      { provider: "ibkr", body: { token: IBKR_TOKEN, queryId: "1234567", expiresAt: null, idempotencyKey: key() } },
      UI_ACTOR,
    );
    const shared = key();
    await syncIntegration(db, userId, "binance", shared, UI_ACTOR);
    await expect(syncIntegration(db, userId, "ibkr", shared, UI_ACTOR)).rejects.toMatchObject({ status: 409 });
  });

  it("si se borra la conexión mientras se lee al proveedor, la sincronización no recrea cuentas", async () => {
    const userId = await newUser();
    const base = createFakeFetch({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    // El borrado ocurre justo después de la primera llamada a Binance, cuando la sincronización ya leyó la credencial.
    let deleted = false;
    vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
      if (!deleted) {
        deleted = true;
        await deleteIntegration(db, userId, "binance", key(), UI_ACTOR);
      }
      return base(input, init);
    }) as typeof fetch);

    await expect(syncIntegration(db, userId, "binance", key(), UI_ACTOR)).rejects.toMatchObject({ status: 409 });
    expect(await syncedAccounts(userId, "binance")).toHaveLength(0);
    expect(await credsOf(userId)).toHaveLength(0);
  });

  it("sin credenciales no hay nada que sincronizar", async () => {
    const userId = await newUser();
    useFakes({});
    await expect(syncIntegration(db, userId, "binance", key(), UI_ACTOR)).rejects.toThrow(/Primero guarda/);
  });

  it("un fallo de Binance queda en last_error y en la bitácora, sin tocar los saldos", async () => {
    const userId = await newUser();
    const binance: FakeOptions["binance"] = { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } };
    useFakes({ binance });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    // Binance revoca la clave: la siguiente sincronización falla y no escribe nada.
    delete binance[BINANCE_KEY];
    const error = await syncIntegration(db, userId, "binance", key(), UI_ACTOR).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);

    const [cred] = await credsOf(userId);
    expect(cred?.status).toBe("error");
    expect(cred?.lastError).toMatch(/Binance rechazó/);

    const failures = await auditOf(userId, "integrations.sync.binance");
    expect(failures.some((f) => JSON.stringify(f.afterJson).includes("Binance rechazó"))).toBe(true);

    const [root] = await syncedAccounts(userId, "binance");
    expect(root).toMatchObject({ ownBalance: "68850.0000" });
    expect(root?.archivedAt).toBeNull();
  });

  // ---------- Aislamiento entre usuarios ----------

  it("RLS: otro usuario no ve credenciales, holdings ni cuentas sincronizadas", async () => {
    const owner = await newUser();
    const other = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(owner);
    await syncIntegration(db, owner, "binance", key(), UI_ACTOR);

    expect(await asUser(other, (tx) => tx.select().from(integrationCredentials))).toHaveLength(0);
    expect(await asUser(other, (tx) => tx.select().from(accountHoldings))).toHaveLength(0);
    expect(await asUser(other, (tx) => tx.select().from(accounts))).toHaveLength(0);
  });

  it("RLS: no se puede insertar un holding en una cuenta de otro usuario", async () => {
    const owner = await newUser();
    const other = await newUser();
    const ownerAccount = await seedManual(owner);

    await expect(
      asUser(other, (tx) =>
        tx.insert(accountHoldings).values({ userId: other, accountId: ownerAccount, assetSymbol: "BTC", quantity: "1", source: "binance" }),
      ),
    ).rejects.toThrow();
  });

  it("RLS: no se pueden guardar credenciales a nombre de otro usuario", async () => {
    const owner = await newUser();
    const other = await newUser();
    await expect(
      asUser(other, (tx) =>
        tx.insert(integrationCredentials).values({
          userId: owner,
          provider: "binance",
          encryptedPayload: "x",
          iv: "x",
          authTag: "x",
          keyHint: "x",
        }),
      ),
    ).rejects.toThrow();
  });

  // ---------- Cuentas sincronizadas: sin ediciones manuales ----------

  describe("cuentas sincronizadas", () => {
    let userId: string;
    let binanceId: string;

    beforeEach(async () => {
      userId = await newUser();
      useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
      await saveBinance(userId);
      await syncIntegration(db, userId, "binance", key(), UI_ACTOR);
      binanceId = (await syncedAccounts(userId, "binance"))[0]?.id ?? "";
    });

    it("rechaza editar el saldo a mano con 409 y un mensaje claro", async () => {
      const error = await withUserContext(db, userId, (tx) =>
        updateManualBalance(tx, userId, { accountId: binanceId, ownBalance: "5", idempotencyKey: key() }, UI_ACTOR),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(409);
      expect((error as ApiError).message).toContain("sincroniza con Binance");
    });

    it("rechaza cambiar el saldo con upsert_account (MCP) y la deuda con update_card_debt", async () => {
      await expect(
        withUserContext(db, userId, (tx) => upsertAccountMcp(tx, userId, { id: binanceId, ownBalance: "5", idempotencyKey: key() }, UI_ACTOR)),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        withUserContext(db, userId, (tx) => updateCardDebt(tx, userId, { accountId: binanceId, currentDebt: "5", idempotencyKey: key() }, UI_ACTOR)),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("rechaza movimientos a mano que toquen una cuenta sincronizada", async () => {
      const cashId = await seedManual(userId);
      await expect(
        withUserContext(db, userId, (tx) =>
          createTransaction(
            tx,
            userId,
            {
              idempotencyKey: key(),
              type: "transfer",
              amount: "10",
              currency: "USD",
              occurredAt: new Date().toISOString(),
              fromAccountId: binanceId,
              toAccountId: cashId,
            },
            UI_ACTOR,
          ),
        ),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("rechaza archivarla a mano", async () => {
      await expect(withUserContext(db, userId, (tx) => archiveAccount(tx, userId, binanceId, key(), UI_ACTOR))).rejects.toMatchObject({
        status: 409,
      });
    });

    it("las cuentas manuales siguen editables", async () => {
      const cashId = await seedManual(userId);
      const { result } = await withUserContext(db, userId, (tx) =>
        updateManualBalance(tx, userId, { accountId: cashId, ownBalance: "250", idempotencyKey: key() }, UI_ACTOR),
      );
      expect(result.ownBalance).toBe("250.0000");
    });
  });

  // ---------- Renombrar portafolios de IBKR ----------

  describe("renombrar portafolios de IBKR", () => {
    let userId: string;

    const portfolioId = async (externalRef: string) =>
      (await syncedAccounts(userId, "ibkr")).find((r) => r.externalRef === externalRef)?.id ?? "";

    beforeEach(async () => {
      userId = await newUser();
      useFakes({ ibkrStatements: [SYNTHETIC_FLEX_XML] });
      await saveIntegration(
        db,
        userId,
        { provider: "ibkr", body: { token: IBKR_TOKEN, queryId: "1234567", expiresAt: null, idempotencyKey: key() } },
        UI_ACTOR,
      );
      await syncIntegration(db, userId, "ibkr", key(), UI_ACTOR);
    });

    it("el nombre nuevo persiste tras sincronizar y el external_ref no cambia", async () => {
      const id = await portfolioId("ibkr:U1000001");
      const { result, replayed } = await renameSyncedAccount(db, userId, "ibkr", id, { name: "Mi portafolio", idempotencyKey: key() }, UI_ACTOR);
      expect(replayed).toBe(false);
      expect(result).toMatchObject({ id, externalRef: "ibkr:U1000001", name: "Mi portafolio", nameCustom: true });

      await syncIntegration(db, userId, "ibkr", key(), UI_ACTOR);
      const row = (await syncedAccounts(userId, "ibkr")).find((r) => r.id === id);
      expect(row).toMatchObject({
        name: "Mi portafolio",
        nameCustom: true,
        externalRef: "ibkr:U1000001",
        ownBalance: "10700.0000",
      });
    });

    it("sin renombrar, la sincronización usa el alias de IBKR y la cuenta sin alias usa IBKR <accountId>", async () => {
      const names = (await listSyncedAccounts(db, userId, "ibkr")).map((a) => [a.externalRef, a.name, a.nameCustom]);
      expect(names).toEqual(
        expect.arrayContaining([
          ["ibkr:U1000001", "Largo plazo", false],
          ["ibkr:U1000002", "IBKR U1000002", false],
        ]),
      );
    });

    it("la lista de renombrables solo trae portafolios, no la raíz IBKR", async () => {
      const list = await listSyncedAccounts(db, userId, "ibkr");
      expect(list.map((a) => a.externalRef).sort()).toEqual(["ibkr:U1000001", "ibkr:U1000002"]);
    });

    it("la raíz IBKR y las cuentas manuales no se renombran: 404", async () => {
      const root = await portfolioId("ibkr");
      await expect(
        renameSyncedAccount(db, userId, "ibkr", root, { name: "Otro", idempotencyKey: key() }, UI_ACTOR),
      ).rejects.toMatchObject({ status: 404 });

      const manual = await seedManual(userId);
      await expect(
        renameSyncedAccount(db, userId, "ibkr", manual, { name: "Otro", idempotencyKey: key() }, UI_ACTOR),
      ).rejects.toMatchObject({ status: 404 });
    });

    it("un reintento con la misma clave no vuelve a escribir", async () => {
      const id = await portfolioId("ibkr:U1000002");
      const idempotencyKey = key();
      await renameSyncedAccount(db, userId, "ibkr", id, { name: "Cartera B", idempotencyKey }, UI_ACTOR);
      const replay = await renameSyncedAccount(db, userId, "ibkr", id, { name: "Cartera B", idempotencyKey }, UI_ACTOR);
      expect(replay.replayed).toBe(true);
    });

    it("el cambio de nombre queda en la bitácora con el nombre anterior", async () => {
      const id = await portfolioId("ibkr:U1000001");
      await renameSyncedAccount(db, userId, "ibkr", id, { name: "Mi portafolio", idempotencyKey: key() }, UI_ACTOR);
      const [log] = await auditOf(userId, "integrations.rename.ibkr");
      expect(log).toMatchObject({ entityId: id, actorType: "ui" });
      expect(log?.beforeJson).toMatchObject({ name: "Largo plazo", nameCustom: false });
    });
  });

  // ---------- Borrar y vista previa ----------

  it("borrar la conexión archiva sus cuentas con su último saldo y quita las credenciales", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    const { result } = await deleteIntegration(db, userId, "binance", key(), UI_ACTOR);
    expect(result.archivedAccounts).toBe(1);

    const rows = await syncedAccounts(userId, "binance");
    expect(rows.every((r) => r.archivedAt !== null)).toBe(true);
    expect(rows.find((r) => r.externalRef === "binance")?.ownBalance).toBe("68850.0000");
    expect(await credsOf(userId)).toHaveLength(0);
    expect((await listIntegrationStatus(db, userId)).find((s) => s.provider === "binance")?.configured).toBe(false);
  });

  it("sincronizar entrega los saldos de su propia lectura y un reintento no entrega nada", async () => {
    const userId = await newUser();
    const fake = useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    const idempotencyKey = key();

    const snapshots: ProviderSnapshot[] = [];
    await syncIntegration(db, userId, "binance", idempotencyKey, UI_ACTOR, {}, (snapshot) => snapshots.push(snapshot));
    expect(snapshots).toHaveLength(1);

    // El saldo entregado es el que quedó guardado, sin otra lectura al proveedor.
    const [snapshot] = snapshots;
    const preview = toIntegrationPreview(snapshot!);
    expect(preview.accounts.map((a) => a.name)).toEqual(["Binance"]);
    const [root] = await syncedAccounts(userId, "binance");
    expect(preview.accounts[0]?.ownBalance).toBe(root?.ownBalance);
    const btc = preview.accounts[0]?.holdings.find((h) => h.assetSymbol === "BTC");
    expect(btc).toMatchObject({ quantity: "1.1000000000", valueLocal: "66000.0000" });

    const calls = fake.calls.length;
    const replay = await syncIntegration(db, userId, "binance", idempotencyKey, UI_ACTOR, {}, (snapshot) => snapshots.push(snapshot));
    expect(replay.replayed).toBe(true);
    expect(snapshots).toHaveLength(1);
    expect(fake.calls.length).toBe(calls);
  });

  it("la vista previa lee saldos sin guardar nada", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    const preview = await previewIntegration(db, userId, "binance");
    expect(preview.accounts.map((a) => a.name)).toEqual(["Binance"]);
    expect(await syncedAccounts(userId, "binance")).toHaveLength(0);
  });

  it("IBKR: la vista previa muestra los portafolios sin guardar", async () => {
    const userId = await newUser();
    useFakes({ ibkrStatements: [SYNTHETIC_FLEX_XML], ibkrSendXml: FLEX_REFERENCE_XML });
    await saveIntegration(
      db,
      userId,
      { provider: "ibkr", body: { token: IBKR_TOKEN, queryId: "1234567", expiresAt: null, idempotencyKey: key() } },
      UI_ACTOR,
    );
    const preview = await previewIntegration(db, userId, "ibkr");
    // La raíz IBKR no tiene saldo propio: la vista previa muestra solo los portafolios.
    expect(preview.accounts.map((a) => a.name)).toEqual(["Largo plazo", "IBKR U1000002"]);
    expect(await syncedAccounts(userId, "ibkr")).toHaveLength(0);
  });

  // ---------- Cron: sincronizar antes de los snapshots ----------

  it("el trabajo nocturno sincroniza Binance e IBKR antes de escribir snapshots", async () => {
    const userId = await newUser();
    const order: string[] = [];
    await runNightlyJob(db, ENV_ON, TODAY, {
      listUsers: async () => [userId],
      syncUser: async (_db, _uid, provider) => {
        order.push(`sync:${provider}`);
        return "ok";
      },
      snapshot: async () => {
        order.push("snapshot");
      },
    });
    expect(order).toEqual(["sync:binance", "sync:ibkr", "snapshot"]);
  });

  it("con MODULE_INTEGRACIONES apagado el trabajo no sincroniza", async () => {
    const userId = await newUser();
    const syncUser = vi.fn(async () => "ok" as const);
    await runNightlyJob(db, { MODULE_INTEGRACIONES: "false" }, TODAY, {
      listUsers: async () => [userId],
      syncUser,
      snapshot: async () => undefined,
    });
    expect(syncUser).not.toHaveBeenCalled();
  });

  it("el snapshot de la noche toma el saldo recién sincronizado", async () => {
    const userId = await newUser();
    await db.update(userSettings).set({ nativeCurrency: "USD" }).where(eq(userSettings.userId, userId));
    await seedRate();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    await runNightlyJob(appDb, ENV_ON, SNAPSHOT_DAY, { listUsers: async () => [userId] });

    const [binance] = await syncedAccounts(userId, "binance");
    const [snap] = await withUserContext(db, userId, (tx) =>
      tx.select().from(dailyAccountSnapshots).where(eq(dailyAccountSnapshots.accountId, binance?.id ?? "")),
    );
    expect(snap).toMatchObject({ date: SNAPSHOT_DAY, ownBalanceLocal: "68850.0000", currency: "USD" });
  });

  it("un fallo de un usuario no detiene a los demás: queda en last_error y los snapshots se escriben", async () => {
    const good = await newUser();
    const bad = await newUser();
    for (const id of [good, bad]) {
      await db.update(userSettings).set({ nativeCurrency: "USD" }).where(eq(userSettings.userId, id));
    }
    await seedRate();
    const binance: FakeOptions["binance"] = {
      [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" },
      [BAD_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" },
    };
    useFakes({ binance });
    await saveBinance(good, BINANCE_KEY);
    await saveBinance(bad, BAD_KEY);
    // La clave de "bad" deja de ser válida antes de la noche.
    delete binance[BAD_KEY];

    const result = await runNightlyJob(appDb, ENV_ON, SNAPSHOT_DAY, { listUsers: async () => [good, bad] });
    expect(result).toMatchObject({ ok: true, users: 2, failed: 0, integrationFailures: 1 });

    const [badCred] = await credsOf(bad);
    expect(badCred?.status).toBe("error");
    expect(badCred?.lastError).toBeTruthy();

    const [goodBinance] = await syncedAccounts(good, "binance");
    expect(goodBinance?.ownBalance).toBe("68850.0000");
    // El snapshot de totales se escribe para los dos, aunque uno haya fallado al sincronizar.
    const totals = await db
      .select()
      .from(dailySnapshots)
      .where(and(inArray(dailySnapshots.userId, [good, bad]), eq(dailySnapshots.date, SNAPSHOT_DAY)));
    const snapshotUsers = new Set(totals.map((t) => t.userId));
    expect(snapshotUsers).toEqual(new Set([good, bad]));
  });

  // ---------- MCP ----------

  it("sync_integration con confirmación: no lee nada hasta que se aprueba", async () => {
    const userId = await newUser(true);
    const fake = useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    const readsBefore = fake.calls.filter((c) => c.url.endsWith("/api/v3/account")).length;

    const tool = findEnabledWriteTool("sync_integration", ENV_ON);
    expect(tool).toBeDefined();
    const proposed = (await runMcpTool(db, tool!, CALLER(userId), { provider: "binance", idempotencyKey: key() })) as {
      status: string;
      proposalId: string;
    };
    expect(proposed.status).toBe("pending_confirmation");
    expect(fake.calls.filter((c) => c.url.endsWith("/api/v3/account")).length).toBe(readsBefore);

    const approved = await approveAnyPendingWrite(db, userId, proposed.proposalId, (name) => findEnabledWriteTool(name, ENV_ON));
    expect(approved.proposal.status).toBe("approved");
    expect(approved.result).toMatchObject({ provider: "binance", accounts: 1 });

    const [log] = await auditOf(userId, "integrations.sync.binance");
    expect(log).toMatchObject({ actorType: "mcp_client", actorLabel: "Agente de prueba" });

    // Aprobar dos veces no sincroniza de nuevo.
    await expect(approveAnyPendingWrite(db, userId, proposed.proposalId, (name) => findEnabledWriteTool(name, ENV_ON))).rejects.toMatchObject({
      status: 409,
    });
  });

  it("sync_integration sin confirmación se ejecuta al momento", async () => {
    const userId = await newUser(false);
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    const tool = findEnabledWriteTool("sync_integration", ENV_ON);
    const reply = (await runMcpTool(db, tool!, CALLER(userId), { provider: "binance", idempotencyKey: key() })) as {
      status: string;
      result: { provider: string };
    };
    expect(reply).toMatchObject({ status: "applied", result: { provider: "binance" } });
  });

  it("list_holdings devuelve holdings por cuenta y no incluye secretos", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);
    await syncIntegration(db, userId, "binance", key(), UI_ACTOR);

    const read = enabledMcpTools(ENV_ON).find((t) => t.name === "list_holdings");
    expect(read).toBeDefined();
    const accountsView = (await runMcpTool(db, read!, CALLER(userId), {})) as Array<{ name: string }>;
    expect(accountsView.map((a) => a.name)).toEqual(["Binance"]);
    const json = JSON.stringify(accountsView);
    expect(json).toContain("BTC");
    expect(json).not.toContain(BINANCE_KEY);
    expect(json).not.toContain(BINANCE_SECRET);
  });

  it("get_integration_status devuelve el estado de cada proveedor sin secretos", async () => {
    const userId = await newUser();
    useFakes({ binance: { [BINANCE_KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    await saveBinance(userId);

    const read = enabledMcpTools(ENV_ON).find((t) => t.name === "get_integration_status");
    const status = (await runMcpTool(db, read!, CALLER(userId), {})) as Array<{ provider: string; configured: boolean; keyHint: string | null }>;
    expect(status.find((s) => s.provider === "binance")).toMatchObject({ configured: true, keyHint: BINANCE_KEY.slice(-4) });
    expect(status.find((s) => s.provider === "ibkr")).toMatchObject({ configured: false });
    expect(JSON.stringify(status)).not.toContain(BINANCE_SECRET);
  });

  it("con MODULE_INTEGRACIONES apagado, las herramientas de integraciones no se exponen", () => {
    const off = { MODULE_INTEGRACIONES: "false" };
    expect(findEnabledWriteTool("sync_integration", off)).toBeUndefined();
    const names = enabledMcpTools(off).map((t) => t.name);
    expect(names).not.toContain("list_holdings");
    expect(names).not.toContain("get_integration_status");
    expect(names).not.toContain("sync_integration");
  });
});

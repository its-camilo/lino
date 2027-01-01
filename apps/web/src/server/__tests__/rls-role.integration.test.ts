import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountHoldings,
  auditLogs,
  createDb,
  type Db,
  type DbTransaction,
  dailyAccountSnapshots,
  dailyHoldingSnapshots,
  dailySnapshots,
  fxRates,
  integrationCredentials,
  oauthAuthorizationCodes,
  oauthClients,
  oauthGrants,
  oauthTokens,
  sessions,
  transactions,
  userSettings,
  users,
  withUserContext,
} from "@lino/db";
import { createAccount } from "../accounts";
import { buildAnalysis } from "../analysis";
import { authenticateMcpToken, createMcpToken } from "../mcp-tokens";
import { listUserIds, snapshotUser } from "../snapshots";

// Base de datos de prueba, migrada con 0007. Sin DATABASE_URL, la suite se omite.
const DATABASE_URL = process.env.DATABASE_URL;
// Rol de la aplicación: sin superusuario y sin BYPASSRLS, así RLS sí aplica.
const APP_ROLE = "lino_app";
// Tablas con RLS que la app lee sin WHERE user_id. Nombres fijos, no vienen del usuario.
const RLS_TABLES = [
  "accounts",
  "transactions",
  "daily_snapshots",
  "daily_account_snapshots",
  "daily_holding_snapshots",
  "audit_logs",
  "mcp_tokens",
  "integration_credentials",
  "account_holdings",
] as const;

const SEED_DATE = "2027-01-15";
const TODAY = "2027-03-10";
const NOW = "2027-03-10T15:00:00Z";
const PERIOD = { period: "custom" as const, from: "2027-03-01", to: "2027-03-10" };
const REDIRECT = "http://localhost:33418/callback";
// Fecha y pareja sintéticas para la prueba de fx_rates. Se borran al terminar.
// La suite de integraciones usa 2031-01-15 con USD/COP, así que GBP/COP no choca.
const FX_DATE = "2020-01-02";
const FX_MARKER = "prueba-rls-role";

const FUTURE = () => new Date(Date.now() + 60 * 60 * 1000);

// Código de error de Postgres dentro de la cadena de causas que arma Drizzle.
function pgCode(err: unknown): string | undefined {
  let current: unknown = err;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

// 42501 = insufficient_privilege (permiso denegado).
async function expectPermissionDenied(fn: () => Promise<unknown>): Promise<void> {
  const err = await fn().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err, "la operación debió fallar").toBeDefined();
  expect(pgCode(err)).toBe("42501");
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!DATABASE_URL)("rol lino_app y RLS real contra Postgres", () => {
  // Dueño de las migraciones: siembra datos y verifica sin RLS.
  let admin: Db;
  // Conexión como lino_app desde el inicio de la sesión.
  let appDb: Db;
  const userA = randomUUID();
  const userB = randomUUID();
  const extraUserIds: string[] = [];
  const clientIds: string[] = [];

  // Siembra un usuario con una fila en cada tabla con RLS. Todo pasa por withUserContext.
  async function seedUser(id: string, label: string): Promise<void> {
    await admin.insert(users).values({ id, name: `Usuario ${label}`, email: `${id}@example.test` });
    await withUserContext(admin, id, async (tx) => {
      await tx.insert(userSettings).values({ userId: id, displayName: label, nativeCurrency: "COP" });
      const { result } = await createAccount(tx, id, {
        name: `Banco ${label}`,
        kind: "bank",
        currency: "COP",
        ownBalance: "1000",
        idempotencyKey: `seed-${randomUUID()}`,
      });
      const accountId = result.id;

      await tx.insert(transactions).values({
        userId: id,
        type: "income",
        amount: "100",
        currency: "COP",
        occurredAt: new Date(),
        toAccountId: accountId,
      });
      await tx.insert(dailySnapshots).values({
        userId: id,
        date: SEED_DATE,
        nativeCurrency: "COP",
        grossBalance: "1000",
        totalDebt: "0",
        netWorth: "1000",
        availableCredit: "0",
        buyingPower: "1000",
      });
      await tx.insert(dailyAccountSnapshots).values({
        userId: id,
        accountId,
        date: SEED_DATE,
        ownBalanceLocal: "1000",
        subtreeBalanceNative: "1000",
        currency: "COP",
        fxRate: "1",
      });
      await tx.insert(dailyHoldingSnapshots).values({
        userId: id,
        accountId,
        date: SEED_DATE,
        assetSymbol: "BTC",
        quantity: "1",
        valueLocal: "1000",
        currency: "COP",
        source: "prueba",
      });
      await tx.insert(auditLogs).values({ userId: id, actorType: "ui", entityType: "account", entityId: accountId });
      await createMcpToken(tx, id, { label: `MCP ${label}`, scopes: ["lino:read"] });
      await tx.insert(integrationCredentials).values({
        userId: id,
        provider: "binance",
        encryptedPayload: "prueba",
        iv: "prueba",
        authTag: "prueba",
        keyHint: "prueba",
      });
      await tx.insert(accountHoldings).values({
        userId: id,
        accountId,
        assetSymbol: "BTC",
        quantity: "1",
        source: "prueba",
      });
    });
  }

  // Filas visibles de una tabla bajo lino_app. Con userId fija el contexto; sin él, no hay usuario.
  async function visibleUserIds(table: (typeof RLS_TABLES)[number], userId: string | null): Promise<string[]> {
    const run = async (tx: DbTransaction): Promise<string[]> => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.raw(APP_ROLE)}`);
      const result = await tx.execute<{ user_id: string }>(sql.raw(`SELECT user_id FROM ${table}`));
      return result.rows.map((row) => row.user_id);
    };
    return userId ? withUserContext(admin, userId, run) : admin.transaction(run);
  }

  // Grant y token OAuth de un usuario, insertados bajo su contexto como lo hace la app.
  async function seedGrant(userId: string, clientId: string): Promise<string> {
    return withUserContext(appDb, userId, async (tx) => {
      const [grant] = await tx
        .insert(oauthGrants)
        .values({ userId, clientId, scopes: ["lino:read"] })
        .returning({ id: oauthGrants.id });
      if (!grant) throw new Error("No se creó el grant de prueba");
      return grant.id;
    });
  }

  async function seedAccessToken(
    userId: string,
    grantId: string,
    accessHash: string,
    authorizationCodeHash?: string,
  ): Promise<void> {
    await withUserContext(appDb, userId, async (tx) => {
      await tx.insert(oauthTokens).values({
        grantId,
        userId,
        accessTokenHash: accessHash,
        accessExpiresAt: FUTURE(),
        authorizationCodeHash: authorizationCodeHash ?? null,
      });
    });
  }

  beforeAll(async () => {
    admin = createDb(DATABASE_URL);
    appDb = createDb(DATABASE_URL, { options: `-c role=${APP_ROLE}` });
    await seedUser(userA, "A");
    await seedUser(userB, "B");
  });

  afterAll(async () => {
    await admin.delete(users).where(inArray(users.id, [userA, userB, ...extraUserIds]));
    if (clientIds.length > 0) await admin.delete(oauthClients).where(inArray(oauthClients.clientId, clientIds));
    await admin.delete(fxRates).where(eq(fxRates.source, FX_MARKER));
  });

  describe("rol lino_app", () => {
    it("existe, sin superusuario y sin BYPASSRLS", async () => {
      const result = await admin.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
        sql`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${APP_ROLE}`,
      );
      expect(result.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    });

    it("la conexión de la app corre como lino_app", async () => {
      const result = await appDb.execute<{ role: string }>(sql`SELECT current_user AS role`);
      expect(result.rows[0]?.role).toBe(APP_ROLE);
    });
  });

  describe("aislamiento por usuario con SET LOCAL ROLE", () => {
    it.each(RLS_TABLES)("%s: con contexto de A solo devuelve filas de A", async (table) => {
      const ids = await visibleUserIds(table, userA);
      expect(ids.length).toBeGreaterThan(0);
      expect(new Set(ids)).toEqual(new Set([userA]));
    });

    it.each(RLS_TABLES)("%s: sin contexto de usuario devuelve 0 filas", async (table) => {
      expect(await visibleUserIds(table, null)).toEqual([]);
    });
  });

  describe("flujos de la app bajo lino_app", () => {
    it("Better Auth lee y escribe users y sessions sin contexto de usuario", async () => {
      const id = randomUUID();
      const token = randomBytes(24).toString("base64url");
      extraUserIds.push(id);

      await appDb.insert(users).values({ id, name: "Persona de prueba", email: `${id}@example.test` });
      await appDb.insert(sessions).values({ id: randomUUID(), token, userId: id, expiresAt: FUTURE() });

      const [session] = await appDb.select().from(sessions).where(eq(sessions.token, token));
      expect(session?.userId).toBe(id);

      await appDb.update(users).set({ name: "Renombrada" }).where(eq(users.id, id));
      const [user] = await appDb.select().from(users).where(eq(users.id, id));
      expect(user?.name).toBe("Renombrada");
    });

    it("cron: lista usuarios, escribe fx_rates y guarda el snapshot del día", async () => {
      const userIds = await listUserIds(appDb);
      expect(userIds).toEqual(expect.arrayContaining([userA, userB]));

      await appDb.insert(fxRates).values({
        date: FX_DATE,
        baseCurrency: "GBP",
        quoteCurrency: "COP",
        rate: "4000",
        source: FX_MARKER,
      });
      const [rate] = await appDb.select().from(fxRates).where(eq(fxRates.source, FX_MARKER));
      expect(rate?.rate).toBe("4000.000000");

      await snapshotUser(appDb, userA, TODAY);
      const saved = await withUserContext(appDb, userA, (tx) =>
        tx
          .select({ userId: dailySnapshots.userId })
          .from(dailySnapshots)
          .where(and(eq(dailySnapshots.userId, userA), eq(dailySnapshots.date, TODAY))),
      );
      expect(saved).toHaveLength(1);
    });

    it("MCP: resolve_mcp_token autentica sin contexto de usuario", async () => {
      const created = await withUserContext(admin, userB, (tx) =>
        createMcpToken(tx, userB, { label: "Prueba RLS", scopes: ["lino:read"] }),
      );
      const principal = await authenticateMcpToken(appDb, created.token);
      expect(principal?.userId).toBe(userB);
    });

    it("OAuth: clientes y funciones SECURITY DEFINER funcionan; oauth_revoke_grants no", async () => {
      const clientId = `rls-prueba-${randomUUID()}`;
      clientIds.push(clientId);
      await appDb.insert(oauthClients).values({
        clientId,
        clientName: "Cliente de prueba RLS",
        redirectUris: [REDIRECT],
        grantTypes: ["authorization_code", "refresh_token"],
        tokenEndpointAuthMethod: "none",
      });
      const [client] = await appDb.select().from(oauthClients).where(eq(oauthClients.clientId, clientId));
      expect(client?.clientName).toBe("Cliente de prueba RLS");

      // Grant 1: código canjeado dos veces. El reuso debe revocar sus tokens.
      const grantReuse = await seedGrant(userA, clientId);
      const codeValue = `codigo-${randomUUID()}`;
      const codeHash = sha256(codeValue);
      await withUserContext(appDb, userA, (tx) =>
        tx.insert(oauthAuthorizationCodes).values({
          codeHash,
          clientId,
          userId: userA,
          redirectUri: REDIRECT,
          scopes: ["lino:read"],
          codeChallenge: "desafio-de-prueba",
          expiresAt: FUTURE(),
        }),
      );
      const accessReuse = sha256(`acceso-${randomUUID()}`);
      await seedAccessToken(userA, grantReuse, accessReuse, codeHash);

      const resolveBefore = await appDb.execute<{ user_id: string }>(
        sql`SELECT user_id FROM resolve_oauth_access_token(${accessReuse})`,
      );
      expect(resolveBefore.rows.map((r) => r.user_id)).toEqual([userA]);

      const first = await appDb.execute<{ user_id: string }>(
        sql`SELECT user_id FROM consume_oauth_code(${codeHash})`,
      );
      expect(first.rows.map((r) => r.user_id)).toEqual([userA]);

      // Segundo canje: el código ya se usó, así que la función revoca el grant y no devuelve filas.
      const second = await appDb.execute(sql`SELECT user_id FROM consume_oauth_code(${codeHash})`);
      expect(second.rows).toHaveLength(0);
      const resolveAfterReuse = await appDb.execute(
        sql`SELECT user_id FROM resolve_oauth_access_token(${accessReuse})`,
      );
      expect(resolveAfterReuse.rows).toHaveLength(0);

      // Grant 2: revocación explícita del access token. Va con userB porque la
      // restricción única es (user_id, client_id) y userA ya tiene grant con este cliente.
      const grantRevoke = await seedGrant(userB, clientId);
      const accessRevoke = sha256(`acceso-${randomUUID()}`);
      await seedAccessToken(userB, grantRevoke, accessRevoke);
      const beforeRevoke = await appDb.execute(
        sql`SELECT user_id FROM resolve_oauth_access_token(${accessRevoke})`,
      );
      expect(beforeRevoke.rows).toHaveLength(1);

      await appDb.execute(sql`SELECT revoke_oauth_token(${accessRevoke})`);
      const afterRevoke = await appDb.execute(
        sql`SELECT user_id FROM resolve_oauth_access_token(${accessRevoke})`,
      );
      expect(afterRevoke.rows).toHaveLength(0);

      await expectPermissionDenied(() =>
        appDb.execute(sql`SELECT oauth_revoke_grants(ARRAY[]::uuid[])`),
      );
    });

    it("análisis: buildAnalysis funciona bajo lino_app", async () => {
      const result = await withUserContext(appDb, userA, (tx) =>
        buildAnalysis(tx, userA, PERIOD, "COP", NOW),
      );
      expect(result.nativeCurrency).toBe("COP");
    });

    it("_lino_migrations existe y rechaza INSERT y UPDATE bajo lino_app", async () => {
      const exists = await appDb.execute<{ reg: string | null }>(
        sql`SELECT to_regclass('_lino_migrations')::text AS reg`,
      );
      expect(exists.rows[0]?.reg).not.toBeNull();

      await expectPermissionDenied(() =>
        appDb.execute(sql`INSERT INTO _lino_migrations (name, checksum) VALUES ('prueba-rls', 'prueba')`),
      );
      await expectPermissionDenied(() =>
        appDb.execute(sql`UPDATE _lino_migrations SET checksum = checksum WHERE false`),
      );
    });
  });
});

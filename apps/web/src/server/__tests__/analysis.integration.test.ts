import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AttributionNodeDto, AnalysisResponseSchema, type McpScope, z } from "@lino/contracts";
import { CASH_LABEL } from "@lino/core";
import {
  accountHoldings,
  createDb,
  createPool,
  type Db,
  type DbTransaction,
  dailyHoldingSnapshots,
  dailySnapshots,
  users,
  userSettings,
  withUserContext,
} from "@lino/db";
import { GET as getAnalysis } from "@/app/api/analysis/route";
import { createAccount, updateManualBalance } from "../accounts";
import { buildAnalysis } from "../analysis";
import { buildOverview } from "../overview";
import { createMcpToken } from "../mcp-tokens";
import { handleMcpPost } from "../mcp/handler";
import { listDailySnapshots, snapshotUser } from "../snapshots";
import { createTransaction } from "../transactions";

const DATABASE_URL = process.env.DATABASE_URL;
const APP_ROLE = "lino_test_app";
const ACTOR = { actorType: "ui" as const, actorLabel: "Prueba de análisis" };
// 10-mar-2027, 10:00 en Bogotá: el periodo termina hoy y los saldos se leen en vivo.
const NOW = "2027-03-10T15:00:00Z";
const PERIOD = { period: "custom" as const, from: "2027-03-01", to: "2027-03-10" };

// Prueba fuera de la base: sin MODULE_ANALISIS la ruta responde 404 antes de mirar la sesión.
describe("GET /api/analysis con el módulo apagado", () => {
  it("responde 404", async () => {
    vi.stubEnv("MODULE_ANALISIS", "false");
    try {
      const response = await getAnalysis(new Request("http://localhost/api/analysis?period=1M"));
      expect(response.status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(!DATABASE_URL)("análisis de variación contra Postgres", () => {
  let db: Db;
  let pool: ReturnType<typeof createPool>;
  const userIds: string[] = [];

  async function newUser(): Promise<string> {
    const id = randomUUID();
    await db.insert(users).values({ id, name: "Usuario de prueba", email: `${id}@example.test` });
    await db.insert(userSettings).values({ userId: id, displayName: "Prueba", nativeCurrency: "COP" });
    userIds.push(id);
    return id;
  }

  // Ejecuta como el rol sin privilegios de la aplicación, así RLS sí aplica.
  function asUser<T>(userId: string, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return withUserContext(db, userId, async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.raw(APP_ROLE)}`);
      return fn(tx);
    });
  }

  function analyze(userId: string, query = PERIOD, now = NOW) {
    return withUserContext(db, userId, (tx) => buildAnalysis(tx, userId, query, "COP", now));
  }

  async function createCash(userId: string, input: { name: string; kind: "bank" | "cajita" | "portfolio" | "crypto"; ownBalance: string; parentId?: string }) {
    const { result } = await asUser(userId, (tx) =>
      createAccount(tx, userId, {
        name: input.name,
        kind: input.kind,
        currency: "COP",
        ownBalance: input.ownBalance,
        parentId: input.parentId,
        idempotencyKey: `seed-${randomUUID()}`,
      }),
    );
    return result.id;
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

  describe("escenario con movimientos en Nu y su cajita", () => {
    let userId: string;
    let nuId: string;
    let cajitaId: string;

    beforeAll(async () => {
      userId = await newUser();
      nuId = await createCash(userId, { name: "Nu", kind: "bank", ownBalance: "1000000" });
      cajitaId = await createCash(userId, { name: "Viaje", kind: "cajita", ownBalance: "0", parentId: nuId });

      await snapshotUser(db, userId, "2027-03-01");

      // Ingreso de 200.000 a Nu el 2 de marzo.
      await asUser(userId, (tx) =>
        createTransaction(tx, userId, {
          idempotencyKey: `ing-${randomUUID()}`,
          type: "income",
          amount: "200000",
          currency: "COP",
          occurredAt: "2027-03-02T17:00:00Z",
          toAccountId: nuId,
        }),
      );
      await snapshotUser(db, userId, "2027-03-02");

      // Transferencia interna de 300.000 de Nu a la cajita el 3 de marzo.
      await asUser(userId, (tx) =>
        createTransaction(tx, userId, {
          idempotencyKey: `trf-${randomUUID()}`,
          type: "transfer",
          amount: "300000",
          currency: "COP",
          occurredAt: "2027-03-03T17:00:00Z",
          fromAccountId: nuId,
          toAccountId: cajitaId,
        }),
      );
      await snapshotUser(db, userId, "2027-03-03");

      // Nu sube a 950.000 por rendimiento (saldo manual, sin movimiento).
      await asUser(userId, (tx) =>
        updateManualBalance(tx, userId, { accountId: nuId, ownBalance: "950000", idempotencyKey: `bal-${randomUUID()}` }, ACTOR),
      );
      await snapshotUser(db, userId, "2027-03-04");
    });

    it("elige el 1 de marzo como punto de partida y el periodo termina hoy en vivo", async () => {
      const analysis = await analyze(userId);
      expect(analysis.status).toBe("ready");
      expect(analysis.period.baseDate).toBe("2027-03-01");
      expect(analysis.period.endDate).toBe("2027-03-10");
      expect(analysis.period.live).toBe(true);
    });

    it("el total sube 250.000 (25 %) y la respuesta cumple el contrato", async () => {
      const analysis = await analyze(userId);
      expect(analysis.startValue).toBe("1000000.0000");
      expect(analysis.endValue).toBe("1250000.0000");
      expect(analysis.change).toBe("250000.0000");
      expect(analysis.changePct).toBe("25.00");
      expect(() => AnalysisResponseSchema.parse(analysis)).not.toThrow();
    });

    it("separa el aporte externo, el cambiario y el residuo, y el cierre es exacto", async () => {
      const { attribution, change } = await analyze(userId);
      expect(attribution).not.toBeNull();
      expect(attribution!.externalFlow).toBe("200000.0000");
      expect(attribution!.fxEffect).toBe("0.0000");
      expect(attribution!.residual).toBe("0.0000");

      const ownSum = (nodes: AttributionNodeDto[]): number =>
        nodes.reduce((total, node) => total + Number(node.amount) + ownSum(node.children), 0);
      const parts = ownSum(attribution!.nodes) + Number(attribution!.externalFlow) + Number(attribution!.fxEffect);
      expect(parts + Number(attribution!.residual)).toBeCloseTo(Number(change), 4);
    });

    it("Nu aporta su rendimiento menos la salida a la cajita, y la cajita solo su entrada", async () => {
      const { attribution } = await analyze(userId);
      const nu = attribution!.nodes.find((node) => node.name === "Nu")!;
      expect(nu.performance).toBe("50000.0000");
      expect(nu.transfers).toBe("-300000.0000");
      expect(nu.amount).toBe("-250000.0000");
      // El subárbol de Nu muestra solo lo que creció, sin la transferencia.
      expect(nu.subtreeAmount).toBe("50000.0000");
      expect(nu.assets).toBeNull();

      const cajita = nu.children.find((node) => node.name === "Viaje")!;
      expect(cajita.amount).toBe("300000.0000");
      expect(cajita.points).toBe("30.00");
    });

    it("el TWR es 4,17 % y no hay caída, con 9 días de periodo", async () => {
      const { metrics } = await analyze(userId);
      expect(metrics).not.toBeNull();
      expect(metrics!.twrPct).toBe("4.17");
      expect(metrics!.maxDrawdownPct).toBe("0.00");
      expect(metrics!.days).toBe(9);
      expect(metrics!.cagrPct).toBeNull();
      expect(metrics!.projection.basis).toBe("twr_periodo");
    });

    it("el texto lleva el total y el aporte externo en puntos", async () => {
      const { text } = await analyze(userId);
      expect(text).toContain("el total varió +25,0 % (+$ 250.000)");
      expect(text).toContain("+20,0 pp por aportes y retiros netos");
    });

    it("sin holdings no hay desglose por activo", async () => {
      const { attribution } = await analyze(userId);
      for (const node of attribution!.nodes) {
        expect(node.assets).toBeNull();
        expect(node.assetsNote).toBeNull();
      }
    });
  });

  describe("sin historial o sin cuentas", () => {
    it("sin cuentas responde sin_cuentas", async () => {
      const userId = await newUser();
      const analysis = await analyze(userId);
      expect(analysis.status).toBe("sin_cuentas");
      expect(analysis.attribution).toBeNull();
    });

    it("con una cuenta y sin snapshots pide volver mañana", async () => {
      const userId = await newUser();
      await createCash(userId, { name: "Nu", kind: "bank", ownBalance: "100" });
      const analysis = await analyze(userId);
      expect(analysis.status).toBe("historial_insuficiente");
      expect(analysis.message).toContain("23:00");
      expect(analysis.text).toBeNull();
    });
  });

  describe("desglose por activo", () => {
    it("reparte el cambio de una cartera entre el activo y el efectivo", async () => {
      const userId = await newUser();
      const portfolioId = await createCash(userId, { name: "IBKR Portafolio", kind: "portfolio", ownBalance: "100000" });
      await asUser(userId, (tx) =>
        tx.insert(accountHoldings).values({
          userId,
          accountId: portfolioId,
          assetSymbol: "ETF1",
          quantity: "10",
          valueNative: "100000",
          currency: "COP",
          source: "ibkr",
        }),
      );
      await snapshotUser(db, userId, "2027-03-01");

      // Hoy la cartera vale 120.000 con la misma cantidad: todo el cambio es precio.
      await asUser(userId, async (tx) => {
        await tx.update(accountHoldings).set({ valueNative: "120000.0000" }).where(eq(accountHoldings.assetSymbol, "ETF1"));
      });
      await asUser(userId, (tx) =>
        updateManualBalance(tx, userId, { accountId: portfolioId, ownBalance: "120000", idempotencyKey: `bal-${randomUUID()}` }, ACTOR),
      );

      const { attribution } = await analyze(userId);
      const portfolio = attribution!.nodes.find((node) => node.name === "IBKR Portafolio")!;
      expect(portfolio.amount).toBe("20000.0000");
      expect(portfolio.assetsNote).toBeNull();
      const etf = portfolio.assets!.find((asset) => asset.label === "ETF1")!;
      expect(etf.amount).toBe("20000.0000");
      expect(etf.quantityEffect).toBe("0.0000");
      expect(etf.priceEffect).toBe("20000.0000");
      const cash = portfolio.assets!.find((asset) => asset.label === CASH_LABEL)!;
      expect(cash.amount).toBe("0.0000");
    });

    it("sin foto de holdings al inicio, el nodo queda sin desglose y lo dice", async () => {
      const userId = await newUser();
      const cryptoId = await createCash(userId, { name: "Cripto", kind: "crypto", ownBalance: "0" });
      await snapshotUser(db, userId, "2027-03-01");
      // Día anterior a la marca de holdings: el snapshot existe pero no se tomó la foto.
      await db
        .update(dailySnapshots)
        .set({ holdingsSnapshotted: false })
        .where(and(eq(dailySnapshots.userId, userId), eq(dailySnapshots.date, "2027-03-01")));

      await asUser(userId, (tx) =>
        tx.insert(accountHoldings).values({
          userId,
          accountId: cryptoId,
          assetSymbol: "BTC",
          quantity: "1",
          valueNative: "50000",
          currency: "COP",
          source: "binance",
        }),
      );
      await asUser(userId, (tx) =>
        updateManualBalance(tx, userId, { accountId: cryptoId, ownBalance: "50000", idempotencyKey: `bal-${randomUUID()}` }, ACTOR),
      );

      const { attribution } = await analyze(userId);
      const crypto = attribution!.nodes.find((node) => node.name === "Cripto")!;
      expect(crypto.assets).toBeNull();
      expect(crypto.assetsNote).toContain("Sin foto de holdings al inicio");
    });

    it("con foto de inicio vacía, el activo nuevo cuenta todo como cambio de cantidad", async () => {
      const userId = await newUser();
      const cryptoId = await createCash(userId, { name: "Cripto", kind: "crypto", ownBalance: "0" });
      // La foto del día existe aunque no haya holdings: el inicio de verdad estaba vacío.
      await snapshotUser(db, userId, "2027-03-01");

      await asUser(userId, (tx) =>
        tx.insert(accountHoldings).values({
          userId,
          accountId: cryptoId,
          assetSymbol: "BTC",
          quantity: "1",
          valueNative: "50000",
          currency: "COP",
          source: "binance",
        }),
      );
      await asUser(userId, (tx) =>
        updateManualBalance(tx, userId, { accountId: cryptoId, ownBalance: "50000", idempotencyKey: `bal-${randomUUID()}` }, ACTOR),
      );

      const { attribution } = await analyze(userId);
      const crypto = attribution!.nodes.find((node) => node.name === "Cripto")!;
      expect(crypto.assetsNote).toBeNull();
      const btc = crypto.assets!.find((asset) => asset.label === "BTC")!;
      expect(btc.amount).toBe("50000.0000");
      expect(btc.quantityEffect).toBe("50000.0000");
      expect(btc.priceEffect).toBe("0.0000");
      const cash = crypto.assets!.find((asset) => asset.label === CASH_LABEL)!;
      expect(cash.amount).toBe("0.0000");
    });
  });

  describe("fecha base", () => {
    it("usa el último snapshot anterior al inicio aunque no sea el día anterior", async () => {
      const userId = await newUser();
      await createCash(userId, { name: "Nu", kind: "bank", ownBalance: "100" });
      await snapshotUser(db, userId, "2027-02-20");
      await snapshotUser(db, userId, "2027-03-03");

      const analysis = await analyze(userId);
      expect(analysis.status).toBe("ready");
      expect(analysis.period.baseDate).toBe("2027-02-20");
      expect(analysis.startValue).toBe("100.0000");
    });

    it("sin snapshot anterior al inicio, usa el primero dentro del periodo", async () => {
      const userId = await newUser();
      await createCash(userId, { name: "Nu", kind: "bank", ownBalance: "100" });
      await snapshotUser(db, userId, "2027-03-03");
      await snapshotUser(db, userId, "2027-03-05");

      const analysis = await analyze(userId);
      expect(analysis.period.baseDate).toBe("2027-03-03");
    });
  });

  describe("aislamiento por usuario (RLS)", () => {
    it("un usuario no ve las fotos diarias ni los holdings de otro", async () => {
      const owner = await newUser();
      const intruder = await newUser();
      const cashId = await createCash(owner, { name: "Nu", kind: "bank", ownBalance: "500" });
      await asUser(owner, (tx) =>
        tx.insert(accountHoldings).values({
          userId: owner,
          accountId: cashId,
          assetSymbol: "USDX",
          quantity: "1",
          valueNative: "500",
          currency: "COP",
          source: "manual",
        }),
      );
      await snapshotUser(db, owner, "2027-03-01");

      const ownerDays = await asUser(owner, (tx) => tx.select({ id: dailySnapshots.id }).from(dailySnapshots));
      expect(ownerDays.length).toBeGreaterThan(0);

      const seenDays = await asUser(intruder, (tx) => tx.select({ id: dailySnapshots.id }).from(dailySnapshots));
      expect(seenDays).toHaveLength(0);

      const seenHoldings = await asUser(intruder, (tx) =>
        tx.select({ id: dailyHoldingSnapshots.id }).from(dailyHoldingSnapshots),
      );
      expect(seenHoldings).toHaveLength(0);

      await expect(
        asUser(intruder, (tx) =>
          tx.insert(dailySnapshots).values({
            userId: owner,
            date: "2027-03-05",
            nativeCurrency: "COP",
            grossBalance: "0",
            totalDebt: "0",
            netWorth: "0",
            availableCredit: "0",
            buyingPower: "0",
          }),
        ),
      ).rejects.toThrow();
    });

    it("la cuenta de una foto de holding debe ser del mismo usuario", async () => {
      const owner = await newUser();
      const intruder = await newUser();
      const foreignAccount = await createCash(owner, { name: "Ajena", kind: "bank", ownBalance: "1" });
      await expect(
        asUser(intruder, (tx) =>
          tx.insert(dailyHoldingSnapshots).values({
            userId: intruder,
            accountId: foreignAccount,
            date: "2027-03-05",
            assetSymbol: "X",
            quantity: "1",
            currency: "COP",
            source: "manual",
          }),
        ),
      ).rejects.toThrow();
    });
  });

  describe("aislamiento explícito por userId (sin SET ROLE)", () => {
    // La conexión de estas pruebas es superusuario y salta RLS, como el rol de Neon. Aquí solo el filtro
    // por user_id separa los datos: si una consulta olvida el filtro, la prueba falla.
    it("análisis, Inicio y snapshots de un usuario no incluyen fechas ni saldos de otro", async () => {
      const owner = await newUser();
      const other = await newUser();
      await createCash(owner, { name: "Nu propia", kind: "bank", ownBalance: "1000" });
      await createCash(other, { name: "Banco ajeno", kind: "bank", ownBalance: "9000000" });
      await snapshotUser(db, owner, "2027-03-01");
      // El otro usuario tiene un snapshot anterior al inicio: si la fecha base no filtra, lo tomaría.
      await snapshotUser(db, other, "2027-02-20");
      await snapshotUser(db, other, "2027-03-01");
      await snapshotUser(db, other, "2027-03-02");
      await snapshotUser(db, owner, "2027-03-05");

      const analysis = await withUserContext(db, owner, (tx) => buildAnalysis(tx, owner, PERIOD, "COP", NOW));
      expect(analysis.status).toBe("ready");
      expect(analysis.period.baseDate).toBe("2027-03-01");
      expect(analysis.startValue).toBe("1000.0000");
      expect(analysis.series.map((point) => point.date)).toEqual(["2027-03-01", "2027-03-05", "2027-03-10"]);
      expect(analysis.attribution!.nodes.map((node) => node.name)).toEqual(["Nu propia"]);

      const overview = await withUserContext(db, owner, (tx) => buildOverview(tx, owner, PERIOD, "COP", NOW));
      expect(overview.series.map((point) => point.date)).toEqual(["2027-03-01", "2027-03-05", "2027-03-10"]);

      const snapshots = await withUserContext(db, owner, (tx) => listDailySnapshots(tx, owner, { limit: 90 }));
      expect(snapshots.map((row) => row.date)).toEqual(["2027-03-05", "2027-03-01"]);

      const otherAnalysis = await withUserContext(db, other, (tx) => buildAnalysis(tx, other, PERIOD, "COP", NOW));
      expect(otherAnalysis.series.map((point) => point.date)).toEqual(["2027-03-01", "2027-03-02", "2027-03-10"]);
      expect(otherAnalysis.startValue).toBe("9000000.0000");
    });
  });

  describe("herramientas MCP del análisis", () => {
    it("con el módulo apagado no se listan; con él encendido aparecen y responden", async () => {
      const userId = await newUser();
      await createCash(userId, { name: "Nu", kind: "bank", ownBalance: "1000" });
      await snapshotUser(db, userId, "2027-03-01");

      const { token } = await asUser(userId, (tx) =>
        createMcpToken(tx, userId, { label: "Análisis", scopes: ["lino:read"] as McpScope[] }),
      );

      const listNames = async (env: Record<string, string | undefined>) => {
        const response = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" }, env);
        const Tools = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
        return Tools.parse(response).result.tools.map((tool) => tool.name);
      };

      expect(await listNames({})).not.toContain("get_variation_attribution");
      const enabled = await listNames({ MODULE_ANALISIS: "true" });
      expect(enabled).toContain("get_variation_attribution");
      expect(enabled).toContain("get_performance_metrics");

      const reply = await rpc(
        token,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_performance_metrics", arguments: { period: "1M" } },
        },
        { MODULE_ANALISIS: "true" },
      );
      const Reply = z.object({
        result: z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })) }),
      });
      const parsed = Reply.parse(reply);
      expect(parsed.result.isError).not.toBe(true);
      const payload = z.object({ status: z.enum(["ready", "sin_cuentas", "historial_insuficiente"]) });
      expect(payload.parse(JSON.parse(parsed.result.content[0]!.text)).status).toBeDefined();
    });
  });

  async function rpc(token: string, body: unknown, env: Record<string, string | undefined>): Promise<unknown> {
    const response = await handleMcpPost(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      }),
      { db, env },
    );
    return response.json();
  }
});

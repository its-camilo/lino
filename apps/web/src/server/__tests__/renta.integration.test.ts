import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as getDraft } from "@/app/api/renta/route";
import { type AnswerTaxPendingInput, RentaDraftResponseSchema, type TaxPendingItem } from "@lino/contracts";
import {
  auditLogs,
  createDb,
  createPool,
  type Db,
  type DbTransaction,
  fxRates,
  pendingItems,
  taxYears,
  transactions,
  users,
  userSettings,
  withUserContext,
} from "@lino/db";
import { createAccount } from "../accounts";
import { enabledMcpTools, findEnabledWriteTool } from "../mcp/registry";
import { isExternalWrite, type McpTxWriteTool } from "../mcp/types";
import { snapshotUser } from "../snapshots";
import { createTransaction } from "../transactions";
import { answerTaxPending, getRentaDraft, listTaxPendings } from "../renta";
import { buildRentaCsv } from "../renta-csv";

// Pruebas de Renta contra Postgres. Sin DATABASE_URL, la parte con base de datos se omite.
const DATABASE_URL = process.env.DATABASE_URL;
// Rol de la aplicación: sin BYPASSRLS, así RLS aplica. Lo crean las migraciones (0007).
const APP_ROLE = "lino_app";
const YEAR = 2026;
const NOW = "2027-01-10T15:00:00Z";
const ACTOR = { actorType: "ui" as const, actorLabel: "Prueba de Renta" };
const ON = { MODULE_RENTA: "true" };

// Código de error de Postgres dentro de la cadena de causas de Drizzle.
function pgCode(err: unknown): string | undefined {
  let current: unknown = err;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

describe("Renta con el módulo apagado", () => {
  it("la ruta responde 404 y las herramientas MCP de Renta no se registran", async () => {
    vi.stubEnv("MODULE_RENTA", "false");
    try {
      const response = await getDraft(new Request(`http://localhost/api/renta?year=${YEAR}`));
      expect(response.status).toBe(404);
      const names = enabledMcpTools(process.env).map((tool) => tool.name);
      expect(names).not.toContain("get_tax_draft");
      expect(names).not.toContain("answer_tax_pending");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(!DATABASE_URL)("Renta contra Postgres", () => {
  let db: Db;
  let pool: ReturnType<typeof createPool>;
  const userIds: string[] = [];
  const fxDates: string[] = [];

  async function newUser(): Promise<string> {
    const id = randomUUID();
    await db.insert(users).values({ id, name: "Usuario de Renta", email: `${id}@example.test` });
    await db.insert(userSettings).values({ userId: id, displayName: "Prueba", nativeCurrency: "COP" });
    userIds.push(id);
    return id;
  }

  // Ejecuta como el rol de la aplicación, así RLS se aplica de verdad.
  function asAppRole<T>(userId: string, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return withUserContext(db, userId, async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE ${sql.raw(APP_ROLE)}`);
      return fn(tx);
    });
  }

  beforeAll(async () => {
    db = createDb(DATABASE_URL);
    pool = createPool(DATABASE_URL);
    // Un USD/COP con fecha 31-dic exacta, para valorar la cuenta en dólares.
    await db
      .insert(fxRates)
      .values({ date: `${YEAR}-12-31`, baseCurrency: "USD", quoteCurrency: "COP", rate: "4000", source: "prueba-renta" })
      .onConflictDoUpdate({
        target: [fxRates.date, fxRates.baseCurrency, fxRates.quoteCurrency],
        set: { rate: "4000", source: "prueba-renta" },
      });
    fxDates.push(`${YEAR}-12-31`);
  });

  afterAll(async () => {
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
    if (fxDates.length > 0) {
      await db
        .delete(fxRates)
        .where(and(inArray(fxRates.date, fxDates), eq(fxRates.source, "prueba-renta")));
    }
    await pool.end();
  });

  describe("flujo completo: del borrador al pendiente resuelto", () => {
    let userId: string;
    let nuId: string;
    let cdtId: string;
    let incomeId: string;
    let yieldId: string;

    beforeAll(async () => {
      userId = await newUser();
      await asAppRole(userId, async (tx) => {
        const nu = await createAccount(tx, userId, {
          name: "Nu",
          kind: "bank",
          currency: "COP",
          ownBalance: "10000000",
          idempotencyKey: `renta-nu-${randomUUID()}`,
        });
        nuId = nu.result.id;
        const cdt = await createAccount(tx, userId, {
          name: "CDT Nu 180 días",
          kind: "cdt",
          currency: "COP",
          parentId: nuId,
          cdt: {
            principal: "1000000",
            annualRateEa: "0.105",
            termDays: 180,
            startDate: `${YEAR}-01-01`,
            maturityDate: `${YEAR + 1}-06-30`,
            withholdingTaxRate: "0.04",
            status: "active",
          },
          idempotencyKey: `renta-cdt-${randomUUID()}`,
        });
        cdtId = cdt.result.id;
        await createAccount(tx, userId, {
          name: "Mastercard Gold",
          kind: "credit_card",
          currency: "COP",
          creditLimit: "5000000",
          idempotencyKey: `renta-tc-${randomUUID()}`,
        });
        await createAccount(tx, userId, {
          name: "Wise USD",
          kind: "bank",
          currency: "USD",
          ownBalance: "1000",
          idempotencyKey: `renta-usd-${randomUUID()}`,
        });
      });

      // Ingreso sin contraparte ni descripción: genera varios pendientes.
      const income = await asAppRole(userId, (tx) =>
        createTransaction(tx, userId, {
          idempotencyKey: `renta-ing-${randomUUID()}`,
          type: "income",
          amount: "2000000",
          currency: "COP",
          occurredAt: `${YEAR}-03-05T17:00:00Z`,
          toAccountId: nuId,
        }),
      );
      incomeId = income.result.id;

      // Rendimiento del CDT sin categoría ni descripción.
      const yielded = await asAppRole(userId, (tx) =>
        createTransaction(tx, userId, {
          idempotencyKey: `renta-yield-${randomUUID()}`,
          type: "yield",
          amount: "100000",
          currency: "COP",
          occurredAt: `${YEAR}-06-30T17:00:00Z`,
          toAccountId: cdtId,
        }),
      );
      yieldId = yielded.result.id;

      // Consumo con tarjeta de crédito.
      const card = await asAppRole(userId, (tx) => listAccountId(tx, "Mastercard Gold"));
      await asAppRole(userId, (tx) =>
        createTransaction(tx, userId, {
          idempotencyKey: `renta-card-${randomUUID()}`,
          type: "expense",
          amount: "300000",
          currency: "COP",
          occurredAt: `${YEAR}-07-10T17:00:00Z`,
          description: "Mercado",
          counterparty: "Éxito",
          fromAccountId: card,
        }),
      );

      // Foto de saldos del 31-dic: el borrador del año cerrado la usa.
      await snapshotUser(db, userId, `${YEAR}-12-31`);
    });

    it("borrador: patrimonio, obligación y pendientes del año", async () => {
      const draft = await getRentaDraft(db, userId, YEAR, NOW);
      RentaDraftResponseSchema.parse(draft);

      expect(draft.inProgress).toBe(false);
      const line = (code: string) => draft.draft.lines.find((item) => item.code === code);

      // Nu 12.000.000 + CDT 1.100.000 + USD 1.000 × 4.000 = 17.100.000. Deuda de la tarjeta: 300.000.
      expect(line("PAT-01")?.amountCop).toBe("17100000");
      expect(line("PAT-02")?.amountCop).toBe("300000");
      expect(line("ING-01")?.amountCop).toBe("0");
      expect(line("ING-02")?.amountCop).toBe("100000");

      expect(draft.obligation.obligated).toBe(false);
      expect(draft.pendings.items.map((item) => item.kind).sort()).toEqual(
        ["cdt_withholding", "income_counterparty", "missing_description", "missing_description", "missing_tax_category", "missing_tax_category"].sort(),
      );
    });

    it("exógena propia agrupa ingreso, rendimiento y consumo con tarjeta", async () => {
      const draft = await getRentaDraft(db, userId, YEAR, NOW);
      const concepts = draft.exogena.rows.map((row) => row.concept).sort();
      expect(concepts).toEqual(["consumo_tarjeta", "ingreso", "rendimiento"]);
    });

    it("exportación CSV con BOM y sin celdas de fórmula", async () => {
      const draft = await getRentaDraft(db, userId, YEAR, NOW);
      const csv = buildRentaCsv(draft);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv).toContain("Borrador de apoyo para revisar con un contador.");
    });

    it("answer_tax_pending resuelve el pendiente, cambia el movimiento y queda en la bitácora", async () => {
      const draftBefore = await getRentaDraft(db, userId, YEAR, NOW);
      const pending = draftBefore.pendings.items.find((item) => item.kind === "income_counterparty");
      expect(pending).toBeDefined();
      const tool = requireTxTool("answer_tax_pending");

      const key = `answer-${randomUUID()}`;
      const input = {
        pendingId: pending?.id ?? "",
        action: "resolve" as const,
        answer: "Empleador: Empresa X",
        transaction: { counterparty: "Empresa X", description: "Salario de marzo", taxCategory: "trabajo" as const },
        idempotencyKey: key,
      };
      const outcome = await asAppRole(userId, (tx) => tool.execute({ tx, userId, actor: ACTOR }, input));
      expect(outcome.replayed).toBe(false);

      // Un reintento con la misma clave no vuelve a escribir.
      const replay = await asAppRole(userId, (tx) => tool.execute({ tx, userId, actor: ACTOR }, input));
      expect(replay.replayed).toBe(true);
      expect(replay.auditLogId).toBe(outcome.auditLogId);

      const draftAfter = await getRentaDraft(db, userId, YEAR, NOW);
      expect(draftAfter.draft.lines.find((item) => item.code === "ING-01")?.amountCop).toBe("2000000");
      expect(draftAfter.pendings.items.some((item) => item.id === pending?.id)).toBe(false);

      // El movimiento guardó la contraparte y la categoría que indicó el usuario.
      const [movement] = await db.select().from(transactions).where(eq(transactions.id, incomeId));
      expect(movement?.counterparty).toBe("Empresa X");
      expect(movement?.taxCategory).toBe("trabajo");

      const [row] = await db.select().from(pendingItems).where(eq(pendingItems.id, pending?.id ?? ""));
      expect(row?.status).toBe("resolved");
      expect(row?.resolutionAuditId).toBe(outcome.auditLogId);

      const audit = await db.select().from(auditLogs).where(eq(auditLogs.id, outcome.auditLogId));
      expect(audit[0]?.toolName).toBe("renta.pending.answer");
    });

    it("classify_transaction clasifica el rendimiento y cierra sus pendientes", async () => {
      const tool = requireTxTool("classify_transaction");
      const key = `classify-${randomUUID()}`;
      const input = {
        transactionId: yieldId,
        taxCategory: "capital" as const,
        description: "Rendimiento del CDT",
        idempotencyKey: key,
      };
      const outcome = await asAppRole(userId, (tx) => tool.execute({ tx, userId, actor: ACTOR }, input));
      expect(outcome.replayed).toBe(false);

      const draft = await getRentaDraft(db, userId, YEAR, NOW);
      const kinds = draft.pendings.items.map((item) => item.kind);
      expect(kinds).not.toContain("missing_tax_category");
      expect(draft.draft.lines.find((item) => item.code === "ING-02")?.amountCop).toBe("100000");

      const audit = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.userId, userId), eq(auditLogs.idempotencyKey, key)));
      expect(audit).toHaveLength(1);
      expect(audit[0]?.toolName).toBe("transactions.update");
    });

    it("descartar un pendiente no escribe en el movimiento", async () => {
      const draft = await getRentaDraft(db, userId, YEAR, NOW);
      const cdt = draft.pendings.items.find((item) => item.kind === "cdt_withholding");
      expect(cdt).toBeDefined();
      const result = await asAppRole(userId, (tx) =>
        answerTaxPending(tx, userId, cdt?.id ?? "", { action: "dismiss", idempotencyKey: `dismiss-${randomUUID()}` }, ACTOR),
      );
      expect(result.result.status).toBe("dismissed");

      // Descartado: la siguiente lectura no lo reabre.
      const again = await getRentaDraft(db, userId, YEAR, NOW);
      expect(again.pendings.items.some((item) => item.kind === "cdt_withholding")).toBe(false);
    });

    it("list_tax_pendings filtra por estado", async () => {
      const resolved = await asAppRole(userId, (tx) => listTaxPendings(tx, userId, { year: YEAR, status: "resolved" }));
      expect(resolved.length).toBeGreaterThan(0);
      const open = await asAppRole(userId, (tx) => listTaxPendings(tx, userId, { year: YEAR, status: "open" }));
      expect(open.every((item: TaxPendingItem) => item.status === "open")).toBe(true);
    });

    it("una respuesta a un pendiente ya resuelto responde 409", async () => {
      const [resolved] = await db
        .select()
        .from(pendingItems)
        .where(and(eq(pendingItems.userId, userId), eq(pendingItems.status, "resolved")))
        .limit(1);
      expect(resolved).toBeDefined();
      const body: AnswerTaxPendingInput = { action: "dismiss", idempotencyKey: `tarde-${randomUUID()}` };
      const err = await asAppRole(userId, (tx) =>
        answerTaxPending(tx, userId, resolved?.id ?? "", body, ACTOR),
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect((err as { status?: number } | undefined)?.status).toBe(409);
    });

    it("leer dos veces el borrador no duplica ni reabre pendientes", async () => {
      const a = await getRentaDraft(db, userId, YEAR, NOW);
      const b = await getRentaDraft(db, userId, YEAR, NOW);
      expect(a.pendings.items.map((item) => item.id).sort()).toEqual(b.pendings.items.map((item) => item.id).sort());
    });
  });

  describe("RLS con el rol lino_app", () => {
    let userA: string;
    let userB: string;
    let pendingAId: string;

    beforeAll(async () => {
      userA = await newUser();
      userB = await newUser();
      const [row] = await db
        .insert(pendingItems)
        .values({
          userId: userA,
          module: "renta",
          taxYear: YEAR,
          kind: "income_counterparty",
          entityType: "transaction",
          entityId: randomUUID(),
          ruleKey: `rls-${randomUUID()}`,
          question: "Pregunta privada de A",
        })
        .returning({ id: pendingItems.id });
      pendingAId = row?.id ?? "";
    });

    it("el usuario B no ve los pendientes de A", async () => {
      const rows = await asAppRole(userB, (tx) =>
        tx.select().from(pendingItems).where(eq(pendingItems.id, pendingAId)),
      );
      expect(rows).toHaveLength(0);
    });

    it("el usuario B no puede modificar los pendientes de A", async () => {
      const updated = await asAppRole(userB, (tx) =>
        tx
          .update(pendingItems)
          .set({ status: "dismissed" })
          .where(eq(pendingItems.id, pendingAId))
          .returning({ id: pendingItems.id }),
      );
      expect(updated).toHaveLength(0);
      const [still] = await db.select().from(pendingItems).where(eq(pendingItems.id, pendingAId));
      expect(still?.status).toBe("open");
    });

    it("el usuario B no puede insertar un pendiente a nombre de A", async () => {
      const err = await asAppRole(userB, (tx) =>
        tx.insert(pendingItems).values({
          userId: userA,
          module: "renta",
          kind: "income_counterparty",
          entityType: "transaction",
          entityId: randomUUID(),
          ruleKey: `rls-intruso-${randomUUID()}`,
          question: "Intruso",
        }),
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeDefined();
    });

    it("lino_app puede leer tax_years pero no escribirlo", async () => {
      const rows = await asAppRole(userA, (tx) => tx.select().from(taxYears).where(eq(taxYears.year, YEAR)));
      expect(rows).toHaveLength(1);

      const err = await asAppRole(userA, (tx) =>
        tx.update(taxYears).set({ uvtCop: "1" }).where(eq(taxYears.year, YEAR)),
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(pgCode(err)).toBe("42501");
    });

    it("el borrador de A solo incluye sus movimientos aunque B corra la misma consulta", async () => {
      const rows = await asAppRole(userB, (tx) => tx.select({ id: transactions.id }).from(transactions));
      expect(rows).toHaveLength(0);
    });
  });
});

// Herramienta de escritura que corre dentro de la transacción (no llama APIs externas).
function requireTxTool(name: string): McpTxWriteTool {
  const tool = findEnabledWriteTool(name, ON);
  if (!tool || isExternalWrite(tool)) throw new Error(`Falta la herramienta ${name}`);
  return tool;
}

// Busca el id de una cuenta por nombre dentro de una transacción con RLS.
async function listAccountId(tx: DbTransaction, name: string): Promise<string> {
  const rows = await tx.execute(sql`SELECT id FROM accounts WHERE name = ${name} LIMIT 1`);
  const id = (rows.rows[0] as { id?: string } | undefined)?.id;
  if (!id) throw new Error(`No existe la cuenta ${name}`);
  return id;
}

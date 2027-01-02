import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CreateAccountInput, type CreateTransactionInput, type McpScope, z } from "@lino/contracts";
import {
  accounts,
  auditLogs,
  createDb,
  createPool,
  type Db,
  type DbTransaction,
  mcpPendingWrites,
  mcpTokens,
  transactions,
  users,
  userSettings,
  withUserContext,
} from "@lino/db";
import { DELETE as deleteMcp, GET as getMcp } from "@/app/api/mcp/route";
import { createAccount } from "../../accounts";
import { revertAuditEntry } from "../../audit-revert";
import { createMcpToken } from "../../mcp-tokens";
import { approvePendingWrite, listPendingWrites, queuePendingWrite, rejectPendingWrite } from "../../pending-writes";
import { createTransaction, updateTransaction } from "../../transactions";
import { handleMcpPost } from "../handler";
import { findEnabledWriteTool } from "../registry";

const DATABASE_URL = process.env.DATABASE_URL;
const LABEL = "Agente de prueba";
const APP_ROLE = "lino_test_app";

// Respuesta de tools/call: contenido de texto y bandera de error.
const ToolReply = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  }),
});

// Resultado de una escritura MCP: aplicada, pendiente o rechazada.
const WriteOutcome = z.object({
  status: z.string(),
  proposalId: z.string().optional(),
  auditLogId: z.string().nullish(),
  replayed: z.boolean().optional(),
  summary: z.string().optional(),
  result: z.unknown().optional(),
});

const IdResult = z.object({ id: z.string() });

describe.skipIf(!DATABASE_URL)("MCP de Lino contra Postgres", () => {
  let db: Db;
  // Pool aparte solo para cerrar las conexiones al terminar.
  let pool: ReturnType<typeof createPool>;
  const userIds: string[] = [];

  // Usuario sintético con su fila de ajustes. aiConfirmWrites decide si las escrituras MCP quedan pendientes.
  async function newUser(aiConfirmWrites: boolean): Promise<string> {
    const id = randomUUID();
    await db.insert(users).values({ id, name: "Usuario de prueba", email: `${id}@example.test` });
    await db.insert(userSettings).values({ userId: id, displayName: "Prueba", aiConfirmWrites });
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

  async function seedCashAccount(userId: string, name: string, ownBalance: string): Promise<string> {
    const input: CreateAccountInput = {
      name,
      kind: "cash",
      currency: "COP",
      ownBalance,
      idempotencyKey: `seed-${randomUUID()}`,
    };
    const { result } = await asUser(userId, (tx) => createAccount(tx, userId, input));
    return result.id;
  }

  async function tokenFor(userId: string, scopes: McpScope[]): Promise<string> {
    const { token } = await asUser(userId, (tx) => createMcpToken(tx, userId, { label: LABEL, scopes }));
    return token;
  }

  async function rpc(token: string | null, body: unknown, env: Record<string, string | undefined> = {}) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await handleMcpPost(
      new Request("http://localhost/api/mcp", { method: "POST", headers, body: JSON.stringify(body) }),
      { db, env },
    );
    return { status: response.status, headers: response.headers, body: (await response.json()) as unknown };
  }

  // Llama una herramienta y devuelve el estado HTTP, el texto y, si no es error, el texto ya como JSON.
  async function callTool(token: string, name: string, args: Record<string, unknown>) {
    const reply = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const parsed = ToolReply.parse(reply.body);
    const text = parsed.result.content[0]?.text ?? "";
    return { status: reply.status, isError: parsed.result.isError === true, text };
  }

  // Escritura MCP: el resultado debe ser un objeto de escritura.
  async function writeOutcome(token: string, name: string, args: Record<string, unknown>) {
    const reply = await callTool(token, name, args);
    if (reply.isError) throw new Error(`La herramienta ${name} falló: ${reply.text}`);
    return WriteOutcome.parse(JSON.parse(reply.text));
  }

  // Id de la bitácora de una escritura aplicada. Sin id no hay nada que revertir.
  function auditIdOf(outcome: z.infer<typeof WriteOutcome>): string {
    if (!outcome.auditLogId) throw new Error("La escritura no devolvió auditLogId");
    return outcome.auditLogId;
  }

  async function balanceOf(accountId: string): Promise<string> {
    const [row] = await db.select({ ownBalance: accounts.ownBalance }).from(accounts).where(eq(accounts.id, accountId));
    if (!row) throw new Error("La cuenta de prueba no existe");
    return row.ownBalance;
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

  describe("aislamiento por usuario (RLS)", () => {
    it("un usuario no ve ni cambia las filas de otro en cuentas, movimientos, tokens, propuestas ni bitácora", async () => {
      const owner = await newUser(false);
      const intruder = await newUser(false);
      const accountId = await seedCashAccount(owner, "Cuenta privada", "500");
      await tokenFor(owner, ["lino:read"]);
      await asUser(owner, (tx) =>
        createTransaction(tx, owner, {
          idempotencyKey: `tx-${randomUUID()}`,
          type: "income",
          amount: "10",
          currency: "COP",
          occurredAt: new Date().toISOString(),
          toAccountId: accountId,
        } satisfies CreateTransactionInput),
      );
      await asUser(owner, (tx) =>
        queuePendingWrite(tx, {
          userId: owner,
          tokenId: null,
          actorType: "mcp_client",
          actorLabel: LABEL,
          toolName: "accounts.update_balance",
          input: { accountId },
          summary: "prueba",
          idempotencyKey: `pend-${randomUUID()}`,
        }),
      );

      await asUser(intruder, async (tx) => {
        expect(await tx.select().from(accounts)).toEqual([]);
        expect(await tx.select().from(transactions)).toEqual([]);
        expect(await tx.select().from(mcpTokens)).toEqual([]);
        expect(await tx.select().from(mcpPendingWrites)).toEqual([]);
        expect(await tx.select().from(auditLogs)).toEqual([]);
      });

      const changed = await asUser(intruder, (tx) =>
        tx.update(accounts).set({ name: "robado" }).where(eq(accounts.id, accountId)).returning(),
      );
      expect(changed).toEqual([]);
      expect(await asUser(owner, (tx) => tx.select({ name: accounts.name }).from(accounts))).toEqual([
        { name: "Cuenta privada" },
      ]);

      await expect(
        asUser(intruder, (tx) =>
          tx.insert(accounts).values({ userId: owner, name: "suplantada", kind: "cash", currency: "COP" }),
        ),
      ).rejects.toThrow();
    });
  });

  describe("autenticación y scopes del endpoint", () => {
    it("sin token o con token inválido responde 401 con WWW-Authenticate", async () => {
      const missing = await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(missing.status).toBe(401);
      expect(missing.headers.get("www-authenticate")).toBe(
        'Bearer realm="lino-mcp", resource_metadata="http://localhost/.well-known/oauth-protected-resource"',
      );

      const invalid = await rpc("lino_token-que-no-existe", { jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(invalid.status).toBe(401);
    });

    it("un token revocado deja de autenticar", async () => {
      const owner = await newUser(false);
      const { token, mcpToken } = await asUser(owner, (tx) =>
        createMcpToken(tx, owner, { label: LABEL, scopes: ["lino:read"] }),
      );
      expect((await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(200);

      await asUser(owner, (tx) =>
        tx.update(mcpTokens).set({ revokedAt: new Date() }).where(eq(mcpTokens.id, mcpToken.id)),
      );
      expect((await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    });

    it("un token de solo lectura recibe 403 con -32003 al llamar una escritura y no escribe", async () => {
      const owner = await newUser(false);
      const accountId = await seedCashAccount(owner, "Solo lectura", "100");
      const readToken = await tokenFor(owner, ["lino:read"]);

      const reply = await rpc(readToken, {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "update_manual_balance",
          arguments: { accountId, ownBalance: "999", idempotencyKey: `ro-${randomUUID()}` },
        },
      });
      expect(reply.status).toBe(403);
      expect(reply.body).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32003 } });
      expect(await balanceOf(accountId)).toBe("100.0000");

      const read = await callTool(readToken, "list_accounts", {});
      expect(read.isError).toBe(false);
    });

    it("GET y DELETE responden 405 con Allow: POST", () => {
      for (const handler of [getMcp, deleteMcp]) {
        const response = handler();
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("POST");
      }
    });
  });

  describe("escrituras idempotentes y reversión atómica", () => {
    it("repetir la misma escritura no duplica la fila ni la bitácora", async () => {
      const owner = await newUser(false);
      const accountId = await seedCashAccount(owner, "Caja", "1000");
      const token = await tokenFor(owner, ["lino:write"]);
      const key = `tx-${randomUUID()}`;
      const args = {
        idempotencyKey: key,
        type: "expense",
        amount: "120",
        currency: "COP",
        occurredAt: "2026-12-30T15:00:00.000Z",
        fromAccountId: accountId,
        description: "Almuerzo",
      };

      const first = await writeOutcome(token, "create_transaction", args);
      const second = await writeOutcome(token, "create_transaction", args);

      expect(first.status).toBe("applied");
      expect(second.status).toBe("applied");
      expect(second.replayed).toBe(true);
      expect(second.auditLogId).toBe(first.auditLogId);
      expect(await asUser(owner, (tx) => tx.select().from(transactions))).toHaveLength(1);
      expect(await asUser(owner, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.idempotencyKey, key)))).toHaveLength(1);
      expect(await balanceOf(accountId)).toBe("880.0000");
    });

    it("revertir create_transaction restaura el saldo, borra el movimiento y marca revertedAt", async () => {
      const owner = await newUser(false);
      const accountId = await seedCashAccount(owner, "Caja", "1000");
      const token = await tokenFor(owner, ["lino:write"]);
      const created = await writeOutcome(token, "create_transaction", {
        idempotencyKey: `tx-${randomUUID()}`,
        type: "expense",
        amount: "120",
        currency: "COP",
        occurredAt: "2026-12-30T15:00:00.000Z",
        fromAccountId: accountId,
      });
      const auditId = auditIdOf(created);

      await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditId, `rev-${randomUUID()}`));

      expect(await balanceOf(accountId)).toBe("1000.0000");
      expect(await asUser(owner, (tx) => tx.select().from(transactions))).toEqual([]);
      const [entry] = await asUser(owner, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.id, auditId)));
      expect(entry?.revertedAt).not.toBeNull();
    });

    it("revertir dos veces falla con 409, y repetir la misma clave de reversión es idempotente", async () => {
      const owner = await newUser(false);
      const accountId = await seedCashAccount(owner, "Caja", "300");
      const token = await tokenFor(owner, ["lino:write"]);
      const changed = await writeOutcome(token, "update_manual_balance", {
        accountId,
        ownBalance: "450",
        idempotencyKey: `bal-${randomUUID()}`,
      });
      const auditId = auditIdOf(changed);

      const revertKey = `rev-${randomUUID()}`;
      const first = await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditId, revertKey));
      const replay = await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditId, revertKey));
      expect(first.replayed).toBe(false);
      expect(replay.replayed).toBe(true);

      await expect(
        asUser(owner, (tx) => revertAuditEntry(tx, owner, auditId, `rev-${randomUUID()}`)),
      ).rejects.toThrow("Esa entrada ya fue revertida");
      expect(await balanceOf(accountId)).toBe("300.0000");
    });

    it("revertir update_manual_balance deja el saldo exacto", async () => {
      const owner = await newUser(false);
      const accountId = await seedCashAccount(owner, "Banco", "1000.5000");
      const token = await tokenFor(owner, ["lino:write"]);
      const changed = await writeOutcome(token, "update_manual_balance", {
        accountId,
        ownBalance: "2000",
        idempotencyKey: `bal-${randomUUID()}`,
      });
      expect(await balanceOf(accountId)).toBe("2000.0000");

      await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditIdOf(changed), `rev-${randomUUID()}`));
      expect(await balanceOf(accountId)).toBe("1000.5000");
    });

    it("reorder_accounts: reordena las raíces por MCP, list_accounts lo refleja y revertir devuelve el orden", async () => {
      const owner = await newUser(false);
      const first = await seedCashAccount(owner, "Primera", "1");
      const second = await seedCashAccount(owner, "Segunda", "1");
      const token = await tokenFor(owner, ["lino:write"]);

      const moved = await writeOutcome(token, "reorder_accounts", {
        parentId: null,
        accountIds: [second, first],
        idempotencyKey: `ord-${randomUUID()}`,
      });
      expect(moved.status).toBe("applied");

      const listed = await callTool(token, "list_accounts", {});
      const roots = (JSON.parse(listed.text) as { roots: { name: string }[] }).roots.map((root) => root.name);
      expect(roots).toEqual(["Segunda", "Primera"]);

      await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditIdOf(moved), `rev-${randomUUID()}`));
      const restored = await callTool(token, "list_accounts", {});
      expect((JSON.parse(restored.text) as { roots: { name: string }[] }).roots.map((root) => root.name)).toEqual([
        "Primera",
        "Segunda",
      ]);
    });

    it("upsert_account: revertir una creación borra la cuenta; revertir una edición restaura el nombre", async () => {
      const owner = await newUser(false);
      const token = await tokenFor(owner, ["lino:write"]);

      const created = await writeOutcome(token, "upsert_account", {
        name: "Temporal",
        kind: "bank",
        currency: "COP",
        idempotencyKey: `acc-${randomUUID()}`,
      });
      const createdId = IdResult.parse(created.result).id;
      await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditIdOf(created), `rev-${randomUUID()}`));
      expect(await asUser(owner, (tx) => tx.select().from(accounts).where(eq(accounts.id, createdId)))).toEqual([]);

      const accountId = await seedCashAccount(owner, "Nombre original", "50");
      const edited = await writeOutcome(token, "upsert_account", {
        id: accountId,
        name: "Nombre nuevo",
        idempotencyKey: `acc-${randomUUID()}`,
      });
      expect(await asUser(owner, (tx) => tx.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, accountId)))).toEqual([
        { name: "Nombre nuevo" },
      ]);

      await asUser(owner, (tx) => revertAuditEntry(tx, owner, auditIdOf(edited), `rev-${randomUUID()}`));
      const [restored] = await asUser(owner, (tx) => tx.select().from(accounts).where(eq(accounts.id, accountId)));
      expect(restored?.name).toBe("Nombre original");
      expect(restored?.ownBalance).toBe("50.0000");
    });

    it("editar un movimiento recalcula saldos y su reversión devuelve el original", async () => {
      const owner = await newUser(false);
      const checking = await seedCashAccount(owner, "Cuenta", "1000");
      const created = await asUser(owner, (tx) =>
        createTransaction(tx, owner, {
          idempotencyKey: `tx-${randomUUID()}`,
          type: "expense",
          amount: "120",
          currency: "COP",
          occurredAt: "2026-12-30T15:00:00.000Z",
          fromAccountId: checking,
          description: "Original",
        }),
      );
      expect(await balanceOf(checking)).toBe("880.0000");

      const edit = await asUser(owner, (tx) =>
        updateTransaction(tx, owner, created.result.id, {
          id: created.result.id,
          idempotencyKey: `edit-${randomUUID()}`,
          amount: "200",
        }),
      );
      expect(await balanceOf(checking)).toBe("800.0000");

      await asUser(owner, (tx) => revertAuditEntry(tx, owner, edit.auditLogId, `rev-${randomUUID()}`));
      expect(await balanceOf(checking)).toBe("880.0000");
      const [row] = await asUser(owner, (tx) => tx.select().from(transactions).where(eq(transactions.id, created.result.id)));
      expect(row?.amount).toBe("120.0000");
      expect(row?.description).toBe("Original");
    });

    it("una cuenta con movimientos no se puede revertir a su creación", async () => {
      const owner = await newUser(false);
      const token = await tokenFor(owner, ["lino:write"]);
      const created = await writeOutcome(token, "upsert_account", {
        name: "Con movimientos",
        kind: "cash",
        currency: "COP",
        idempotencyKey: `acc-${randomUUID()}`,
      });
      const accountId = IdResult.parse(created.result).id;
      await asUser(owner, (tx) =>
        createTransaction(tx, owner, {
          idempotencyKey: `tx-${randomUUID()}`,
          type: "income",
          amount: "5",
          currency: "COP",
          occurredAt: "2026-12-30T15:00:00.000Z",
          toAccountId: accountId,
        }),
      );
      await expect(
        asUser(owner, (tx) => revertAuditEntry(tx, owner, auditIdOf(created), `rev-${randomUUID()}`)),
      ).rejects.toThrow("La cuenta tiene movimientos");
    });
  });

  describe("propuestas pendientes", () => {
    it("con confirmación activa la escritura queda pendiente sin mutar saldos; aprobarla aplica y audita", async () => {
      const owner = await newUser(true);
      const accountId = await seedCashAccount(owner, "Nu", "1000");
      const token = await tokenFor(owner, ["lino:write"]);

      const key = `bal-${randomUUID()}`;
      const args = { accountId, ownBalance: "2000", idempotencyKey: key };
      const proposed = await writeOutcome(token, "update_manual_balance", args);
      expect(proposed.status).toBe("pending_confirmation");
      expect(proposed.summary).toContain("2000");
      expect(await balanceOf(accountId)).toBe("1000.0000");

      const proposalId = proposed.proposalId ?? "";
      const approved = await asUser(owner, (tx) =>
        approvePendingWrite(tx, owner, proposalId, (name) => findEnabledWriteTool(name, {})),
      );
      expect(await balanceOf(accountId)).toBe("2000.0000");
      expect(approved.proposal.status).toBe("approved");
      expect(approved.proposal.auditLogId).toBe(approved.auditLogId);

      const [entry] = await asUser(owner, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.id, approved.auditLogId)));
      expect(entry).toMatchObject({ actorType: "mcp_client", actorLabel: LABEL, toolName: "accounts.update_balance" });
      expect(entry?.idempotencyKey).toBe(key);

      // Reenviar la misma llamada devuelve la propuesta ya aplicada, sin volver a escribir.
      const replay = await writeOutcome(token, "update_manual_balance", args);
      expect(replay.status).toBe("applied");
      expect(await balanceOf(accountId)).toBe("2000.0000");

      await expect(
        asUser(owner, (tx) => approvePendingWrite(tx, owner, proposalId, (name) => findEnabledWriteTool(name, {}))),
      ).rejects.toThrow("La propuesta ya fue resuelta");
    });

    it("rechazar una propuesta deja los saldos intactos", async () => {
      const owner = await newUser(true);
      const accountId = await seedCashAccount(owner, "Ahorro", "700");
      const token = await tokenFor(owner, ["lino:write"]);
      const proposed = await writeOutcome(token, "update_manual_balance", {
        accountId,
        ownBalance: "9999",
        idempotencyKey: `bal-${randomUUID()}`,
      });
      const proposalId = proposed.proposalId ?? "";

      const rejected = await asUser(owner, (tx) => rejectPendingWrite(tx, proposalId));
      expect(rejected.status).toBe("rejected");
      expect(await balanceOf(accountId)).toBe("700.0000");

      const pending = await asUser(owner, (tx) => listPendingWrites(tx, "pending"));
      expect(pending.map((proposal) => proposal.id)).not.toContain(proposalId);
    });
  });

  describe("módulos apagados", () => {
    it("con MODULE_CUENTAS=false, tools/list no expone herramientas de cuentas", async () => {
      const owner = await newUser(false);
      const token = await tokenFor(owner, ["lino:read"]);

      const reply = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { MODULE_CUENTAS: "false" });
      expect(reply.status).toBe(200);
      const names = z
        .object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
        .parse(reply.body)
        .result.tools.map((tool) => tool.name);

      expect(names).toContain("get_net_worth");
      expect(names).toContain("list_audit_logs");
      expect(names).not.toContain("list_accounts");
      expect(names).not.toContain("upsert_account");
      expect(names).not.toContain("create_transaction");
    });
  });
});

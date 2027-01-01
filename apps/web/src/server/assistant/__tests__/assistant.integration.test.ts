import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type AssistantToolEvent, type CreateAccountInput } from "@lino/contracts";
import {
  accounts,
  assistantMessages,
  assistantThreads,
  auditLogs,
  createDb,
  type Db,
  type DbTransaction,
  mcpPendingWrites,
  userSettings,
  users,
  withUserContext,
} from "@lino/db";
import { DELETE as deleteThreadRoute, GET as getThreadRoute } from "@/app/api/assistant/threads/[id]/route";
import { POST as postMessageRoute } from "@/app/api/assistant/threads/[id]/messages/route";
import { GET as listThreadsRoute, POST as createThreadRoute } from "@/app/api/assistant/threads/route";
import { createAccount } from "../../accounts";
import { runMcpTool } from "../../mcp/run-tool";
import { enabledMcpTools } from "../../mcp/registry";
import { assistantCaller } from "../caller";
import { type GeminiConfig, runAssistantTurn } from "../gemini";
import { appendMessage, createThread, listMessages } from "../threads";

// Sesión simulada: las rutas leen el usuario con getSessionUser. Aquí se cambia a mano.
const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string; image: string | null } }));
vi.mock("@/server/session", () => ({ getSessionUser: async () => session.user }));

// Base de datos de prueba, migrada con 0008. Sin DATABASE_URL, la suite se omite.
const DATABASE_URL = process.env.DATABASE_URL;
// Rol de la aplicación: sin BYPASSRLS, así RLS sí aplica.
const APP_ROLE = "lino_app";
const CONFIG: GeminiConfig = { apiKey: "clave-de-prueba", model: "gemini-4-hydrogen" };
const ALL_MODULES_ON = { MODULE_ANALISIS: "true", MODULE_INTEGRACIONES: "true", MODULE_ASISTENTE: "true" };

type GeminiEvent = Record<string, unknown>;
interface CapturedBody {
  contents: { role: string; parts: Record<string, unknown>[] }[];
}

// Fetch de Gemini simulado: una respuesta SSE por llamada, en orden. Guarda el cuerpo de cada petición.
function scriptedGemini(replies: GeminiEvent[][]) {
  const bodies: CapturedBody[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as CapturedBody);
    const events = replies.shift();
    if (!events) throw new Error("Se pidió más respuestas de Gemini de las preparadas");
    const text = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("");
    return new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  });
  return { fetch: fetchMock as unknown as typeof fetch, fetchMock, bodies };
}

const textReply = (text: string): GeminiEvent[] => [{ candidates: [{ content: { parts: [{ text }] } }] }];
const callReply = (name: string, args: Record<string, unknown>): GeminiEvent[] => [
  { candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }] },
];

function jsonRequest(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/assistant/threads", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const routeContext = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!DATABASE_URL)("asistente contra Postgres", () => {
  let db: Db;
  const userIds: string[] = [];

  beforeAll(() => {
    db = createDb(DATABASE_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    session.user = null;
  });

  afterAll(async () => {
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
  });

  // Usuario sintético con su fila de ajustes. aiConfirmWrites decide si las escrituras del asistente quedan pendientes.
  async function newUser(aiConfirmWrites = true): Promise<string> {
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

  function loginAs(userId: string): void {
    session.user = { id: userId, email: `${userId}@example.test`, name: "Usuario de prueba", image: null };
  }

  // Herramientas del asistente con todos los módulos encendidos, como en la ruta real.
  const tools = () => enabledMcpTools(ALL_MODULES_ON);

  // Corre un turno del asistente con el actor del usuario, igual que la ruta de mensajes.
  function runTurn(userId: string, fetchFn: typeof fetch, userMessage: string, events: AssistantToolEvent[]) {
    return runAssistantTurn(
      {
        config: CONFIG,
        tools: tools(),
        history: [],
        userMessage,
        runTool: (tool, args) => runMcpTool(db, tool, assistantCaller(userId), args),
        onDelta: () => undefined,
        onTool: (event) => events.push(event),
      },
      { fetch: fetchFn },
    );
  }

  async function seedBank(userId: string, name: string, ownBalance: string): Promise<void> {
    const input: CreateAccountInput = { name, kind: "bank", currency: "COP", ownBalance, idempotencyKey: `seed-${randomUUID()}` };
    await asUser(userId, (tx) => createAccount(tx, userId, input));
  }

  describe("módulo apagado", () => {
    it("responde 404 en todas las rutas sin tocar la base de datos", async () => {
      vi.stubEnv("MODULE_ASISTENTE", "false");
      loginAs(randomUUID());
      const id = randomUUID();

      expect((await listThreadsRoute(jsonRequest("GET"))).status).toBe(404);
      expect((await createThreadRoute(jsonRequest("POST", {}))).status).toBe(404);
      expect((await getThreadRoute(jsonRequest("GET"), routeContext(id))).status).toBe(404);
      expect((await deleteThreadRoute(jsonRequest("DELETE"), routeContext(id))).status).toBe(404);
      const message = await postMessageRoute(jsonRequest("POST", { content: "hola" }), routeContext(id));
      expect(message.status).toBe(404);
    });
  });

  describe("conversaciones y mensajes", () => {
    it("crea, lista, lee y borra conversaciones por la API", async () => {
      vi.stubEnv("MODULE_ASISTENTE", "true");
      const userId = await newUser();
      loginAs(userId);

      const created = await createThreadRoute(jsonRequest("POST", {}));
      expect(created.status).toBe(201);
      const thread = (await created.json()) as { id: string; title: string };
      expect(thread.title).toBe("Nueva conversación");

      const titled = (await (await createThreadRoute(jsonRequest("POST", { title: "Presupuesto" }))).json()) as { id: string; title: string };
      expect(titled.title).toBe("Presupuesto");

      const list = (await (await listThreadsRoute(jsonRequest("GET"))).json()) as { id: string }[];
      expect(list.map((item) => item.id).sort()).toEqual([thread.id, titled.id].sort());

      const detail = await getThreadRoute(jsonRequest("GET"), routeContext(thread.id));
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ thread: { id: thread.id }, messages: [] });

      const deleted = await deleteThreadRoute(jsonRequest("DELETE"), routeContext(thread.id));
      expect(deleted.status).toBe(200);
      expect((await getThreadRoute(jsonRequest("GET"), routeContext(thread.id))).status).toBe(404);
    });

    it("guarda los mensajes en orden cronológico con sus herramientas", async () => {
      const userId = await newUser();
      const thread = await withUserContext(db, userId, (tx) => createThread(tx, userId));

      await withUserContext(db, userId, async (tx) => {
        await appendMessage(tx, userId, thread.id, { role: "user", content: "¿Cuántas cuentas tengo?" });
        await appendMessage(tx, userId, thread.id, {
          role: "assistant",
          content: "Tienes una.",
          toolCalls: [{ name: "list_accounts", status: "ok" }],
        });
      });

      const messages = await withUserContext(db, userId, (tx) => listMessages(tx, userId, thread.id));
      expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
      expect(messages[0]?.toolCalls).toBeNull();
      expect(messages[1]?.toolCalls).toEqual([{ name: "list_accounts", status: "ok" }]);
    });

    it("el stream guarda el mensaje del usuario, renombra el hilo y persiste la respuesta", async () => {
      vi.stubEnv("MODULE_ASISTENTE", "true");
      vi.stubEnv("GEMINI_API_KEY", CONFIG.apiKey);
      const userId = await newUser();
      loginAs(userId);
      const thread = (await (await createThreadRoute(jsonRequest("POST", {}))).json()) as { id: string };
      const gemini = scriptedGemini([textReply("Hola, Camilo.")]);
      vi.stubGlobal("fetch", gemini.fetch);

      const response = await postMessageRoute(
        jsonRequest("POST", { content: "  Hola, ¿cómo va mi plan del mes?  " }),
        routeContext(thread.id),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const body = await response.text();
      expect(body).toContain("event: delta");
      expect(body).toContain("event: done");

      const detail = (await (await getThreadRoute(jsonRequest("GET"), routeContext(thread.id))).json()) as {
        thread: { title: string };
        messages: { role: string; content: string }[];
      };
      expect(detail.thread.title).toBe("Hola, ¿cómo va mi plan del mes?");
      expect(detail.messages.map((message) => [message.role, message.content])).toEqual([
        ["user", "Hola, ¿cómo va mi plan del mes?"],
        ["assistant", "Hola, Camilo."],
      ]);
    });

    it("sin clave de Gemini responde 503 y no guarda el mensaje", async () => {
      vi.stubEnv("MODULE_ASISTENTE", "true");
      vi.stubEnv("GEMINI_API_KEY", "");
      const userId = await newUser();
      loginAs(userId);
      const thread = await withUserContext(db, userId, (tx) => createThread(tx, userId));

      const response = await postMessageRoute(jsonRequest("POST", { content: "hola" }), routeContext(thread.id));
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: "El asistente no está configurado todavía" });

      const saved = await withUserContext(db, userId, (tx) =>
        tx.select().from(assistantMessages).where(eq(assistantMessages.userId, userId)),
      );
      expect(saved).toHaveLength(0);
    });
  });

  describe("flujo completo con Gemini simulado", () => {
    it("lee cuentas y análisis con las herramientas reales", async () => {
      const userId = await newUser();
      await seedBank(userId, "Banco de prueba", "500");
      const events: AssistantToolEvent[] = [];
      const gemini = scriptedGemini([
        callReply("list_accounts", {}),
        callReply("get_variation_attribution", { period: "1M" }),
        textReply("Tienes una cuenta y el análisis está listo."),
      ]);

      const result = await runTurn(userId, gemini.fetch, "¿Qué tengo?", events);

      expect(events.map((event) => [event.name, event.status])).toEqual([
        ["list_accounts", "ok"],
        ["get_variation_attribution", "ok"],
      ]);
      expect(result.text).toBe("Tienes una cuenta y el análisis está listo.");
      // El modelo recibe el saldo real de la base, no uno inventado.
      const firstResponse = JSON.stringify(gemini.bodies[1]?.contents.at(-1));
      expect(firstResponse).toContain("Banco de prueba");
    });

    it("con ai_confirm_writes=true, la escritura queda como propuesta del asistente y no cambia saldos", async () => {
      const userId = await newUser(true);
      const events: AssistantToolEvent[] = [];
      const gemini = scriptedGemini([
        callReply("upsert_account", { name: "Ahorros asistente", kind: "bank", currency: "COP", ownBalance: "0" }),
        textReply("Queda pendiente en Perfil → Pendientes."),
      ]);

      await runTurn(userId, gemini.fetch, "Crea una cuenta Ahorros", events);

      const [event] = events;
      expect(event).toMatchObject({ name: "upsert_account", status: "pending_confirmation" });
      expect(event?.proposalId).toEqual(expect.any(String));

      const proposals = await withUserContext(db, userId, (tx) =>
        tx.select().from(mcpPendingWrites).where(eq(mcpPendingWrites.userId, userId)),
      );
      expect(proposals).toHaveLength(1);
      expect(proposals[0]).toMatchObject({
        id: event?.proposalId,
        actorType: "gemini_assistant",
        actorLabel: "Asistente Lino",
        toolName: "upsert_account",
        status: "pending",
      });
      expect(proposals[0]?.idempotencyKey).toMatch(/^asistente-/);

      const created = await withUserContext(db, userId, (tx) =>
        tx.select().from(accounts).where(eq(accounts.name, "Ahorros asistente")),
      );
      expect(created).toHaveLength(0);
    });

    it("con ai_confirm_writes=false, aplica la escritura y la audita como gemini_assistant", async () => {
      const userId = await newUser(false);
      const events: AssistantToolEvent[] = [];
      const gemini = scriptedGemini([
        callReply("upsert_account", { name: "Cuenta aplicada", kind: "cash", currency: "COP", ownBalance: "10" }),
        textReply("Listo, la cuenta quedó creada."),
      ]);

      await runTurn(userId, gemini.fetch, "Crea una cuenta de efectivo", events);

      expect(events[0]).toMatchObject({ name: "upsert_account", status: "applied" });
      const created = await withUserContext(db, userId, (tx) =>
        tx.select().from(accounts).where(eq(accounts.name, "Cuenta aplicada")),
      );
      expect(created).toHaveLength(1);

      const audit = await withUserContext(db, userId, (tx) =>
        tx
          .select()
          .from(auditLogs)
          .where(and(eq(auditLogs.userId, userId), eq(auditLogs.actorType, "gemini_assistant"))),
      );
      expect(audit.length).toBeGreaterThan(0);
      expect(audit[0]).toMatchObject({ actorType: "gemini_assistant", actorLabel: "Asistente Lino", entityType: "account" });
      expect(audit[0]?.idempotencyKey).toMatch(/^asistente-/);
    });
  });

  describe("aislamiento RLS entre usuarios", () => {
    it("el usuario B no ve, no borra ni escribe en las conversaciones de A", async () => {
      const userA = await newUser();
      const userB = await newUser();
      const thread = await withUserContext(db, userA, (tx) => createThread(tx, userA, "Privada de A"));
      await withUserContext(db, userA, (tx) => appendMessage(tx, userA, thread.id, { role: "user", content: "secreto" }));

      // B no lista ni lee el hilo de A.
      const visible = await asUser(userB, (tx) => tx.select().from(assistantThreads));
      expect(visible.map((row) => row.id)).not.toContain(thread.id);

      // B no puede borrarlo: RLS filtra la fila y no se borra nada.
      const deleted = await asUser(userB, (tx) =>
        tx.delete(assistantThreads).where(eq(assistantThreads.id, thread.id)).returning({ id: assistantThreads.id }),
      );
      expect(deleted).toHaveLength(0);

      // B no puede escribir un mensaje en el hilo de A, ni con su propio user_id ni con el de A.
      await expect(
        asUser(userB, (tx) => appendMessage(tx, userB, thread.id, { role: "user", content: "intruso" })),
      ).rejects.toThrow();
      await expect(
        asUser(userB, (tx) => appendMessage(tx, userA, thread.id, { role: "user", content: "intruso" })),
      ).rejects.toThrow();

      // A sigue teniendo su hilo y su mensaje intacto.
      const stillThere = await asUser(userA, (tx) => listMessages(tx, userA, thread.id));
      expect(stillThere.map((message) => message.content)).toEqual(["secreto"]);
    });

    it("la API responde 404 al usuario B por el hilo de A", async () => {
      vi.stubEnv("MODULE_ASISTENTE", "true");
      const userA = await newUser();
      const userB = await newUser();
      const thread = await withUserContext(db, userA, (tx) => createThread(tx, userA));

      loginAs(userB);
      expect((await getThreadRoute(jsonRequest("GET"), routeContext(thread.id))).status).toBe(404);
      expect((await deleteThreadRoute(jsonRequest("DELETE"), routeContext(thread.id))).status).toBe(404);
      const list = (await (await listThreadsRoute(jsonRequest("GET"))).json()) as { id: string }[];
      expect(list.map((item) => item.id)).not.toContain(thread.id);
    });
  });
});

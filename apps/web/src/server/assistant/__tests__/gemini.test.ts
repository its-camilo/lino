import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type AssistantToolEvent, z } from "@lino/contracts";
import { ApiError } from "../../errors";
import { ALL_MCP_TOOLS } from "../../mcp/registry";
import type { McpTool } from "../../mcp/types";
import { withAssistantIdempotencyKey } from "../../mcp/run-tool";
import {
  ASSISTANT_SYSTEM_PROMPT,
  GeminiError,
  type GeminiConfig,
  readGeminiConfig,
  runAssistantTurn,
  toGeminiDeclaration,
} from "../gemini";
import { readSseData, sseDataFromBlock } from "../sse";

const CONFIG: GeminiConfig = { apiKey: "clave-de-prueba", model: "gemini-4-hydrogen" };
const GENERIC = "El asistente no pudo responder en este momento. Intenta de nuevo.";
const RATE_LIMIT = "Llegamos al límite temporal del plan gratuito de Gemini. Intenta de nuevo en un minuto.";
const HIGH_DEMAND = "Gemini tiene alta demanda en este momento. Intenta de nuevo en unos segundos.";

function tool(name: string): McpTool {
  const found = ALL_MCP_TOOLS.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`Falta la herramienta ${name} en el registro`);
  return found;
}

// Stream SSE partido en trozos pequeños, para que el parser se pruebe con cortes a media línea.
function sseStream(events: unknown[], chunkSize = 7): ReadableStream<Uint8Array> {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("");
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
      }
      controller.close();
    },
  });
}

function okSse(events: unknown[]): Response {
  return new Response(sseStream(events), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function httpError(status: number, retryAfter?: string): Response {
  const headers: Record<string, string> = retryAfter === undefined ? {} : { "Retry-After": retryAfter };
  return new Response(JSON.stringify({ error: { message: "secreto interno no visible" } }), { status, headers });
}

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: {
    systemInstruction?: { parts: { text: string }[] };
    contents: { role: string; parts: Record<string, unknown>[] }[];
    tools?: { functionDeclarations: { name: string; parameters?: unknown }[] }[];
  };
}

// Fetch simulado: responde en orden con las respuestas dadas y guarda cada petición.
function scriptedFetch(responses: Array<() => Response>) {
  const requests: CapturedRequest[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const headers = Object.fromEntries(Object.entries(init.headers as Record<string, string>));
    requests.push({ url, headers, body: JSON.parse(String(init.body)) as CapturedRequest["body"] });
    const next = responses.shift();
    if (!next) throw new Error("Se pidieron más respuestas de las preparadas");
    return next();
  });
  return { fetch: fetchMock as unknown as typeof fetch, requests, fetchMock };
}

function baseInput(overrides: Partial<Parameters<typeof runAssistantTurn>[0]> = {}) {
  return {
    config: CONFIG,
    tools: ALL_MCP_TOOLS,
    history: [],
    userMessage: "¿Cuántas cuentas tengo?",
    runTool: vi.fn(async () => ({ accounts: [] })),
    onDelta: vi.fn(),
    onTool: vi.fn(),
    ...overrides,
  };
}

describe("conversión de herramientas a declaraciones de Gemini", () => {
  const FORBIDDEN_KEYS = ["$schema", "additionalProperties", "unevaluatedProperties", "patternProperties", "$ref", "default", "examples"];
  const ALLOWED_KEYS = new Set(["type", "description", "properties", "required", "items", "enum", "anyOf", "format", "nullable"]);

  // Recorre el esquema y falla si hay una clave que Gemini rechaza o un objeto sin propiedades.
  function assertGeminiSchema(node: unknown, path: string): void {
    if (typeof node !== "object" || node === null) throw new Error(`${path}: nodo no es objeto`);
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      expect(FORBIDDEN_KEYS, `${path} contiene ${key}`).not.toContain(key);
      expect(ALLOWED_KEYS.has(key), `${path} contiene la clave no permitida ${key}`).toBe(true);
    }
    if (record["type"] === "object") {
      expect(record["properties"], `${path} debe tener properties`).toBeTypeOf("object");
    }
    if (record["type"] === "array") expect(record["items"], `${path} debe tener items`).toBeTypeOf("object");
    if (record["type"] !== undefined) expect(["string", "number", "integer", "boolean", "object", "array"]).toContain(record["type"]);
    if (isRecord(record["properties"])) {
      const keys = Object.keys(record["properties"]);
      for (const key of Array.isArray(record["required"]) ? record["required"] : []) {
        expect(keys, `${path} requiere ${String(key)} sin propiedad`).toContain(key);
      }
      for (const [key, child] of Object.entries(record["properties"])) assertGeminiSchema(child, `${path}.${key}`);
    }
    if (isRecord(record["items"])) assertGeminiSchema(record["items"], `${path}[]`);
    for (const branch of Array.isArray(record["anyOf"]) ? record["anyOf"] : []) assertGeminiSchema(branch, `${path}|`);
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  it.each(ALL_MCP_TOOLS.map((t) => [t.name, t] as const))("convierte %s", (_name, t) => {
    const declaration = toGeminiDeclaration(t);
    expect(declaration.name).toBe(t.name);
    expect(declaration.description).toBe(t.description);
    if (declaration.parameters !== undefined) assertGeminiSchema(declaration.parameters, t.name);
  });

  it("no expone idempotencyKey en las escrituras, porque el servidor la genera", () => {
    const writes = ALL_MCP_TOOLS.filter((t) => t.scope === "lino:write");
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) {
      const parameters = toGeminiDeclaration(write).parameters as { properties?: Record<string, unknown>; required?: string[] } | undefined;
      expect(parameters?.properties?.["idempotencyKey"], write.name).toBeUndefined();
      expect(parameters?.required ?? [], write.name).not.toContain("idempotencyKey");
    }
  });

  it("conserva todos los campos de entrada de una lectura", () => {
    const t = tool("list_transactions");
    const parameters = toGeminiDeclaration(t).parameters as { properties: Record<string, unknown> };
    expect(Object.keys(parameters.properties).sort()).toEqual(Object.keys(t.inputSchema.shape).sort());
  });

  it("omite parámetros en herramientas sin argumentos", () => {
    const noArgs: McpTool = {
      name: "sin_argumentos",
      module: "inicio",
      scope: "lino:read",
      description: "Sin entrada",
      inputSchema: z.object({}),
      execute: async () => null,
    };
    expect(toGeminiDeclaration(noArgs)).toEqual({ name: "sin_argumentos", description: "Sin entrada" });
  });
});

describe("clave de idempotencia del asistente", () => {
  it("genera una clave cuando la escritura no trae ninguna", () => {
    const out = withAssistantIdempotencyKey({ name: "x" }) as { idempotencyKey: string; name: string };
    expect(out.name).toBe("x");
    expect(out.idempotencyKey).toMatch(/^asistente-[0-9a-f-]{36}$/);
  });

  it("genera una clave cuando la que llega está vacía", () => {
    const out = withAssistantIdempotencyKey({ idempotencyKey: "   " }) as { idempotencyKey: string };
    expect(out.idempotencyKey).toMatch(/^asistente-/);
  });

  it("respeta la clave que ya trae la llamada", () => {
    const args = { idempotencyKey: "clave-propia-123" };
    expect(withAssistantIdempotencyKey(args)).toBe(args);
  });

  it("no cambia entradas que no son objetos", () => {
    expect(withAssistantIdempotencyKey(null)).toBeNull();
    expect(withAssistantIdempotencyKey("texto")).toBe("texto");
  });
});

describe("parsing SSE", () => {
  it("junta las líneas data de un bloque", () => {
    expect(sseDataFromBlock('event: x\ndata: {"a":1}\ndata:{"b":2}')).toBe('{"a":1}\n{"b":2}');
  });

  it("ignora bloques sin data", () => {
    expect(sseDataFromBlock(": comentario")).toBeNull();
  });

  it("lee eventos aunque el stream se corte en cualquier punto y use CRLF", async () => {
    const events = [{ n: 1, texto: "hola" }, { n: 2, texto: "línea con acentos ñ" }];
    const seen: string[] = [];
    for await (const data of readSseData(sseStream(events, 3))) seen.push(data);
    expect(seen.map((data) => JSON.parse(data) as unknown)).toEqual(events);
  });

  it("emite el último evento aunque no termine con línea vacía", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"ok":true}'));
        controller.close();
      },
    });
    const seen: string[] = [];
    for await (const data of readSseData(stream)) seen.push(data);
    expect(seen).toEqual(['{"ok":true}']);
  });
});

describe("configuración", () => {
  it("sin clave, responde 503 con un mensaje claro", () => {
    const error = (() => {
      try {
        readGeminiConfig(() => undefined);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect((error as ApiError).message).toBe("El asistente no está configurado todavía");
  });

  it("usa el modelo por defecto y acepta GEMINI_MODEL", () => {
    expect(readGeminiConfig((name) => (name === "GEMINI_API_KEY" ? "k" : undefined))).toEqual({
      apiKey: "k",
      model: "gemini-4-hydrogen",
    });
    const values: Record<string, string> = { GEMINI_API_KEY: "k", GEMINI_MODEL: "gemini-otro" };
    expect(readGeminiConfig((name) => values[name]).model).toBe("gemini-otro");
  });

  it("rechaza un nombre de modelo con caracteres raros", () => {
    const values: Record<string, string> = { GEMINI_API_KEY: "k", GEMINI_MODEL: "../otro" };
    expect(() => readGeminiConfig((name) => values[name])).toThrow(ApiError);
  });
});

describe("turno del asistente", () => {
  it("emite texto en vivo, omite el pensamiento y responde sin herramientas", async () => {
    const { fetch, requests } = scriptedFetch([
      () =>
        okSse([
          { candidates: [{ content: { parts: [{ text: "Pensando...", thought: true }] } }] },
          { candidates: [{ content: { parts: [{ text: "Hola, " }] } }] },
          { candidates: [{ content: { parts: [{ text: "Camilo." }] }, finishReason: "STOP" }] },
        ]),
    ]);
    const onDelta = vi.fn();
    const result = await runAssistantTurn(baseInput({ onDelta }), { fetch });

    expect(onDelta.mock.calls.map((call) => call[0])).toEqual(["Hola, ", "Camilo."]);
    expect(result).toEqual({ text: "Hola, Camilo.", toolCalls: [] });
    expect(requests[0]?.body.systemInstruction?.parts[0]?.text).toBe(ASSISTANT_SYSTEM_PROMPT);
    expect(requests[0]?.body.contents.at(-1)).toEqual({ role: "user", parts: [{ text: "¿Cuántas cuentas tengo?" }] });
  });

  it("usa la clave en el header, nunca en la URL, y el modelo va en la ruta", async () => {
    const { fetch, requests } = scriptedFetch([() => okSse([{ candidates: [{ content: { parts: [{ text: "ok" }] } }] }])]);
    await runAssistantTurn(baseInput(), { fetch });

    const [request] = requests;
    expect(request?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse",
    );
    expect(request?.url).not.toContain(CONFIG.apiKey);
    expect(request?.headers["x-goog-api-key"]).toBe(CONFIG.apiKey);
  });

  it("hace function calling multi-turno y conserva thoughtSignature y la parte original del modelo", async () => {
    const signature = "firma-de-pensamiento-xyz";
    const payload = { accounts: [{ name: "Banco" }] };
    const { fetch, requests } = scriptedFetch([
      () =>
        okSse([
          { candidates: [{ content: { parts: [{ text: "Voy a revisar. " }] } }] },
          {
            candidates: [
              {
                content: {
                  parts: [{ functionCall: { name: "list_accounts", args: {} }, thoughtSignature: signature }],
                },
              },
            ],
          },
        ]),
      () => okSse([{ candidates: [{ content: { parts: [{ text: "Tienes una cuenta." }] } }] }]),
    ]);
    const runTool = vi.fn<(tool: McpTool, args: Record<string, unknown>) => Promise<unknown>>(async () => payload);
    const onDelta = vi.fn();
    const onTool = vi.fn();

    const result = await runAssistantTurn(baseInput({ runTool, onDelta, onTool }), { fetch });

    expect(runTool).toHaveBeenCalledTimes(1);
    expect(runTool.mock.calls[0]?.[0]).toMatchObject({ name: "list_accounts" });
    expect(runTool.mock.calls[0]?.[1]).toEqual({});

    // La segunda petición lleva el turno del modelo con su firma, seguido de la respuesta de la herramienta.
    const second = requests[1]?.body.contents ?? [];
    const modelTurn = second.at(-2);
    expect(modelTurn?.role).toBe("model");
    expect(modelTurn?.parts).toEqual([
      { text: "Voy a revisar. " },
      { functionCall: { name: "list_accounts", args: {} }, thoughtSignature: signature },
    ]);
    expect(second.at(-1)).toEqual({
      role: "user",
      parts: [{ functionResponse: { name: "list_accounts", response: payload } }],
    });

    expect(onDelta.mock.calls.map((call) => call[0])).toEqual(["Voy a revisar. ", "Tienes una cuenta."]);
    expect(onTool).toHaveBeenCalledWith({ name: "list_accounts", status: "ok" });
    expect(result.text).toBe("Voy a revisar. Tienes una cuenta.");
    expect(result.toolCalls).toEqual([{ name: "list_accounts", status: "ok" }]);
  });

  it("reporta una escritura pendiente con su proposalId y su resumen", async () => {
    const proposalId = randomUUID();
    const { fetch } = scriptedFetch([
      () =>
        okSse([
          {
            candidates: [
              {
                content: {
                  parts: [{ functionCall: { name: "upsert_account", args: { name: "Ahorros", kind: "bank" } } }],
                },
              },
            ],
          },
        ]),
      () => okSse([{ candidates: [{ content: { parts: [{ text: "Queda pendiente en Perfil → Pendientes." }] } }] }]),
    ]);
    const runTool = vi.fn(async () => ({
      status: "pending_confirmation",
      proposalId,
      summary: "Crear cuenta Ahorros",
      message: "pendiente",
    }));
    const onTool = vi.fn();

    const result = await runAssistantTurn(baseInput({ runTool, onTool }), { fetch });

    const expected: AssistantToolEvent = {
      name: "upsert_account",
      status: "pending_confirmation",
      summary: "Crear cuenta Ahorros",
      proposalId,
    };
    expect(onTool).toHaveBeenCalledWith(expected);
    expect(result.toolCalls).toEqual([expected]);
  });

  it("devuelve el error seguro de la herramienta al modelo y sigue el turno", async () => {
    const { fetch, requests } = scriptedFetch([
      () => okSse([{ candidates: [{ content: { parts: [{ functionCall: { name: "list_accounts", args: {} } }] } }] }]),
      () => okSse([{ candidates: [{ content: { parts: [{ text: "No pude leer tus cuentas." }] } }] }]),
    ]);
    const runTool = vi.fn(async () => {
      throw new ApiError(400, "Datos inválidos");
    });

    const result = await runAssistantTurn(baseInput({ runTool }), { fetch });

    const response = requests[1]?.body.contents.at(-1)?.parts[0] as { functionResponse: { response: unknown } };
    expect(response.functionResponse.response).toEqual({ error: "Datos inválidos" });
    expect(result.toolCalls).toEqual([{ name: "list_accounts", status: "error", summary: "Datos inválidos" }]);
  });

  it("no ejecuta herramientas que no estén habilitadas", async () => {
    const { fetch } = scriptedFetch([
      () => okSse([{ candidates: [{ content: { parts: [{ functionCall: { name: "no_existe", args: {} } }] } }] }]),
      () => okSse([{ candidates: [{ content: { parts: [{ text: "Listo." }] } }] }]),
    ]);
    const runTool = vi.fn();
    const result = await runAssistantTurn(baseInput({ runTool }), { fetch });
    expect(runTool).not.toHaveBeenCalled();
    expect(result.toolCalls[0]).toMatchObject({ name: "no_existe", status: "error" });
  });

  it("corta después de seis rondas de llamadas a herramientas", async () => {
    const calls = Array.from({ length: 6 }, () => () =>
      okSse([{ candidates: [{ content: { parts: [{ functionCall: { name: "list_accounts", args: {} } }] } }] }]),
    );
    const { fetch, fetchMock } = scriptedFetch(calls);
    await expect(runAssistantTurn(baseInput(), { fetch })).rejects.toThrow(GeminiError);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("el historial va antes de la pregunta, con el rol model para el asistente", async () => {
    const { fetch, requests } = scriptedFetch([() => okSse([{ candidates: [{ content: { parts: [{ text: "Bien." }] } }] }])]);
    await runAssistantTurn(
      baseInput({
        history: [
          { role: "user", content: "Hola" },
          { role: "assistant", content: "Hola, ¿en qué te ayudo?" },
        ],
      }),
      { fetch },
    );
    expect(requests[0]?.body.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
  });

  it("falla con mensaje claro si el stream trae un error", async () => {
    const { fetch } = scriptedFetch([() => okSse([{ error: { message: "interno" } }])]);
    const error = await runAssistantTurn(baseInput(), { fetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GeminiError);
    expect((error as GeminiError).message).toBe(GENERIC);
  });

  it("informa del bloqueo de seguridad del prompt", async () => {
    const { fetch } = scriptedFetch([() => okSse([{ promptFeedback: { blockReason: "SAFETY" } }])]);
    const error = await runAssistantTurn(baseInput(), { fetch }).catch((e: unknown) => e);
    expect((error as GeminiError).message).toBe("El asistente no puede responder a esa pregunta.");
  });
});

describe("reintentos ante 429 y 503", () => {
  const success = () => okSse([{ candidates: [{ content: { parts: [{ text: "Listo." }] } }] }]);

  it("reintenta 429 con la espera de Retry-After", async () => {
    const { fetch, fetchMock } = scriptedFetch([() => httpError(429, "2"), () => success()]);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const result = await runAssistantTurn(baseInput(), { fetch, sleep });
    expect(result.text).toBe("Listo.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("reintenta 503 con espera exponencial: 1 s y luego 2 s", async () => {
    const { fetch, fetchMock } = scriptedFetch([() => httpError(503), () => httpError(503), () => success()]);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    await runAssistantTurn(baseInput(), { fetch, sleep });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000]);
  });

  it("tras agotar los reintentos de 429, muestra el mensaje del límite gratuito", async () => {
    const { fetch, fetchMock } = scriptedFetch([() => httpError(429), () => httpError(429), () => httpError(429)]);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const error = await runAssistantTurn(baseInput(), { fetch, sleep }).catch((e: unknown) => e);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((error as GeminiError).message).toBe(RATE_LIMIT);
    expect((error as GeminiError).status).toBe(429);
  });

  it("tras agotar los reintentos de 503, muestra el mensaje de alta demanda", async () => {
    const { fetch } = scriptedFetch([() => httpError(503), () => httpError(503), () => httpError(503)]);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const error = await runAssistantTurn(baseInput(), { fetch, sleep }).catch((e: unknown) => e);
    expect((error as GeminiError).message).toBe(HIGH_DEMAND);
  });

  it("no espera ni reintenta si Retry-After es más largo que el límite", async () => {
    const { fetch, fetchMock } = scriptedFetch([() => httpError(429, "120")]);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const error = await runAssistantTurn(baseInput(), { fetch, sleep }).catch((e: unknown) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect((error as GeminiError).message).toBe(RATE_LIMIT);
  });

  it("no reintenta otros errores y no expone el cuerpo de la respuesta", async () => {
    const { fetch, fetchMock } = scriptedFetch([() => httpError(400)]);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const error = await runAssistantTurn(baseInput(), { fetch, sleep }).catch((e: unknown) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect((error as GeminiError).message).toBe(GENERIC);
    expect((error as GeminiError).message).not.toContain("secreto");
  });
});

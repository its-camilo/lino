import { type AssistantToolEvent, type AssistantToolStatus, AssistantToolStatusSchema, z } from "@lino/contracts";
import { ApiError } from "../errors";
import { env } from "../env";
import { toolErrorMessage } from "../mcp/server";
import type { McpTool } from "../mcp/types";
import { readSseData } from "./sse";

// Cliente de la API REST de Gemini con fetch directo. Sin SDK.

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-4-hydrogen";
const MODEL_PATTERN = /^[A-Za-z0-9._-]+$/;
// Rondas máximas de llamadas al modelo en un turno (texto y herramientas).
const MAX_ROUNDS = 6;
// Reintentos ante 429 y 503, con espera exponencial o la de Retry-After.
const MAX_RETRIES = 2;
const BASE_DELAY_MS = 1000;
// Si Gemini pide esperar más que esto, no se espera: la función de Vercel tiene tiempo limitado.
const MAX_RETRY_AFTER_MS = 10_000;

const GENERIC_MESSAGE = "El asistente no pudo responder en este momento. Intenta de nuevo.";
const NOT_CONFIGURED_MESSAGE = "El asistente no está configurado todavía";
const FALLBACK_TEXT = "No tengo una respuesta para eso. ¿Puedes reformular la pregunta?";

// Modo general: lecturas y escrituras de Lino con el mismo criterio de siempre.
export type AssistantMode = "general" | "renta";

// Modo Renta: instrucciones legales del borrador de declaración. Se suma al prompt general.
export const RENTA_SYSTEM_PROMPT = [
  "Modo Renta: ayudas a preparar el borrador de la declaración de renta de una persona natural con los datos de Lino.",
  "Cita los artículos del Estatuto Tributario que uses: 241 (tabla marginal), 269 (patrimonio valorado a la TRM del 31 de diciembre), 336 (tope de rentas exentas y deducciones), 592 y 594-3 (obligación de declarar), 236 a 239 (comparación patrimonial).",
  "Usa las herramientas de Renta (get_tax_draft, list_tax_pendings, answer_tax_pending, classify_transaction) para leer y responder pendientes. Nunca inventes cifras ni valores de UVT: toma los del borrador.",
  "Cuando falte un dato, dilo y propón qué pendiente responder. Responder un pendiente que cambia un movimiento es una escritura: espera la confirmación del usuario.",
  "Supuestos explícitos: si una cifra depende de un criterio, dilo antes de la cifra.",
  "Cierra cada respuesta sobre Renta con este aviso: Borrador de apoyo para revisar con un contador. Lino no presenta declaraciones ante la DIAN ni es asesoría tributaria definitiva.",
].join("\n");

// Instrucciones de sistema de un turno según el modo.
export function systemPromptFor(mode: AssistantMode): string {
  return mode === "renta" ? `${ASSISTANT_SYSTEM_PROMPT}\n${RENTA_SYSTEM_PROMPT}` : ASSISTANT_SYSTEM_PROMPT;
}

export const ASSISTANT_SYSTEM_PROMPT = [
  "Eres el asistente financiero personal de Lino. Habla en español colombiano, directo y claro.",
  "Usa siempre las herramientas para leer datos reales; nunca inventes saldos ni cifras, ni alteres números de Análisis.",
  "Tienes prohibido operar, comprar o vender activos y mover dinero. Lino nunca mueve dinero.",
  "Aclara cuando corresponda que tus respuestas son informativas y no son asesoría financiera, de inversión ni tributaria.",
  "Cuando una escritura quede en pending_confirmation, indícale al usuario que puede aprobarla o rechazarla en Perfil → Pendientes.",
].join("\n");

// Error que puede mostrarse al usuario. El mensaje ya está en español y no trae datos internos.
export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

export interface GeminiConfig {
  apiKey: string;
  model: string;
}

// Lee la configuración del asistente. Sin clave, responde 503 con un mensaje claro.
export function readGeminiConfig(read: (name: string) => string | undefined = env): GeminiConfig {
  const apiKey = read("GEMINI_API_KEY");
  if (!apiKey) throw new ApiError(503, NOT_CONFIGURED_MESSAGE);
  const model = read("GEMINI_MODEL") ?? DEFAULT_MODEL;
  if (!MODEL_PATTERN.test(model)) throw new ApiError(503, NOT_CONFIGURED_MESSAGE);
  return { apiKey, model };
}

// ---------- Esquemas de herramientas ----------

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Solo pasan las claves que Gemini acepta (type, description, properties, required, items, enum, anyOf, format,
// nullable). Lo demás se quita: la validación real la hace Zod en el servidor.
function isNullSchema(node: unknown): boolean {
  return isRecord(node) && node["type"] === "null";
}

// Limpia un nodo de JSON Schema (salida de z.toJSONSchema) al formato de Gemini.
function cleanNode(input: JsonRecord): JsonRecord {
  const out: JsonRecord = {};
  let nullable = false;

  if (typeof input["description"] === "string") out["description"] = input["description"];
  if (typeof input["const"] === "string") out["enum"] = [input["const"]];

  // Gemini no tiene "null": se marca como nullable. anyOf con una sola rama se aplana.
  if (Array.isArray(input["anyOf"])) {
    const branches = input["anyOf"].filter((branch) => {
      if (!isNullSchema(branch)) return true;
      nullable = true;
      return false;
    });
    const [only] = branches;
    if (branches.length === 1 && isRecord(only)) {
      const inner = cleanNode(only);
      const description = out["description"];
      Object.assign(out, inner);
      if (description !== undefined) out["description"] = description;
    } else if (branches.length > 1) {
      out["anyOf"] = branches.filter(isRecord).map(cleanNode);
    }
  }

  let type = input["type"];
  if (Array.isArray(type)) {
    if (type.includes("null")) nullable = true;
    type = type.find((candidate) => candidate !== "null");
  }
  if (type === "null") {
    nullable = true;
    type = undefined;
  }
  if (typeof type === "string" && out["type"] === undefined) out["type"] = type;

  if (isRecord(input["properties"])) {
    const properties: JsonRecord = {};
    for (const [key, value] of Object.entries(input["properties"])) {
      if (isRecord(value)) properties[key] = cleanNode(value);
    }
    out["properties"] = properties;
    out["type"] ??= "object";
    const required = Array.isArray(input["required"])
      ? input["required"].filter((key): key is string => typeof key === "string" && key in properties)
      : [];
    if (required.length > 0) out["required"] = required;
  }

  if (isRecord(input["items"])) out["items"] = cleanNode(input["items"]);
  if (Array.isArray(input["enum"]) && input["enum"].every((value) => typeof value === "string")) {
    out["enum"] = input["enum"];
  }
  // Gemini solo acepta estos formatos en cadenas. El resto (uuid, email...) se quita.
  if (input["format"] === "date-time" || input["format"] === "enum") out["format"] = input["format"];

  if (out["type"] === undefined && out["anyOf"] === undefined) out["type"] = "string";
  if (out["type"] === "array" && out["items"] === undefined) out["items"] = { type: "string" };
  if (out["type"] === "object" && out["properties"] === undefined) out["properties"] = {};
  if (nullable) out["nullable"] = true;

  return out;
}

// Convierte una herramienta MCP en una declaración de función. Las escrituras no piden idempotencyKey:
// el servidor la pone (ver withAssistantIdempotencyKey).
export function toGeminiDeclaration(tool: McpTool): GeminiFunctionDeclaration {
  const schema = z.toJSONSchema(tool.inputSchema, { io: "input", unrepresentable: "any" }) as JsonRecord;

  if (tool.scope === "lino:write" && isRecord(schema["properties"])) {
    delete schema["properties"]["idempotencyKey"];
    if (Array.isArray(schema["required"])) {
      schema["required"] = schema["required"].filter((key) => key !== "idempotencyKey");
    }
  }

  const cleaned = cleanNode(schema);
  const declaration: GeminiFunctionDeclaration = { name: tool.name, description: tool.description };
  // Gemini rechaza un objeto sin propiedades. Las herramientas sin argumentos no llevan parámetros.
  if (isRecord(cleaned["properties"]) && Object.keys(cleaned["properties"]).length > 0) {
    declaration.parameters = cleaned;
  }
  return declaration;
}

// ---------- Partes y mensajes ----------

const PartSchema = z.record(z.string(), z.unknown());

const FunctionCallSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
});

type GeminiPart = JsonRecord;

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

interface ParsedCall {
  id?: string;
  name: string;
  args: JsonRecord;
}

// Un chunk del stream. Solo se valida lo que usa Lino; el resto pasa sin tocar.
const ChunkSchema = z.object({
  candidates: z
    .array(z.object({ content: z.object({ parts: z.array(PartSchema).optional() }).optional() }))
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

function isTextPart(part: GeminiPart): boolean {
  return typeof part["text"] === "string" && part["functionCall"] === undefined;
}

// Une textos consecutivos del mismo tipo (pensamiento o respuesta) sin perder thoughtSignature.
// Un functionCall nunca se une: su firma va pegada a esa parte.
function appendPart(parts: GeminiPart[], part: GeminiPart): void {
  const last = parts.at(-1);
  if (last && isTextPart(last) && isTextPart(part) && Boolean(last["thought"]) === Boolean(part["thought"])) {
    const merged: GeminiPart = { ...last, text: `${String(last["text"])}${String(part["text"])}` };
    const signature = last["thoughtSignature"] ?? part["thoughtSignature"];
    if (signature !== undefined) merged["thoughtSignature"] = signature;
    parts[parts.length - 1] = merged;
    return;
  }
  parts.push(part);
}

// ---------- Llamada HTTP con reintentos ----------

export interface GeminiDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryMessage(status: number): string {
  if (status === 429) return "Llegamos al límite temporal del plan gratuito de Gemini. Intenta de nuevo en un minuto.";
  return "Gemini tiene alta demanda en este momento. Intenta de nuevo en unos segundos.";
}

// Espera antes de reintentar, en milisegundos. Null si la espera sería demasiado larga.
function retryDelay(response: Response, attempt: number): number | null {
  const header = response.headers.get("retry-after");
  if (header !== null) {
    const seconds = Number(header);
    const fromSeconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (!Number.isFinite(fromSeconds) || fromSeconds < 0) return BASE_DELAY_MS * 2 ** attempt;
    return fromSeconds > MAX_RETRY_AFTER_MS ? null : fromSeconds;
  }
  return BASE_DELAY_MS * 2 ** attempt;
}

// Abre el stream de generateContent. Reintenta 429 y 503; otros errores fallan de inmediato.
// La clave va en el header x-goog-api-key, nunca en la URL ni en los registros.
async function openStream(
  config: GeminiConfig,
  body: unknown,
  deps: GeminiDeps,
): Promise<ReadableStream<Uint8Array>> {
  const doFetch = deps.fetch ?? ((input: string, init: RequestInit) => globalThis.fetch(input, init));
  const sleep = deps.sleep ?? defaultSleep;
  const url = `${API_BASE}/${encodeURIComponent(config.model)}:streamGenerateContent?alt=sse`;

  for (let attempt = 0; ; attempt++) {
    const response = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", "x-goog-api-key": config.apiKey },
      body: JSON.stringify(body),
    });

    if (response.ok && response.body) return response.body;

    const retriable = response.status === 429 || response.status === 503;
    if (!retriable) {
      console.error(`Gemini respondió HTTP ${response.status}`);
      throw new GeminiError(GENERIC_MESSAGE, response.status);
    }

    await response.body?.cancel().catch(() => undefined);
    const delay = retryDelay(response, attempt);
    if (attempt >= MAX_RETRIES || delay === null) throw new GeminiError(retryMessage(response.status), response.status);
    await sleep(delay);
  }
}

// ---------- Turno del asistente ----------

export interface AssistantHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantTurnInput {
  config: GeminiConfig;
  tools: readonly McpTool[];
  history: readonly AssistantHistoryMessage[];
  userMessage: string;
  mode?: AssistantMode;
  // Ejecuta una herramienta con el actor del asistente. Devuelve el JSON que se le pasa al modelo.
  runTool: (tool: McpTool, args: JsonRecord) => Promise<unknown>;
  onDelta: (text: string) => void;
  onTool: (event: AssistantToolEvent) => void;
}

export interface AssistantTurnResult {
  text: string;
  toolCalls: AssistantToolEvent[];
}

interface RoundResult {
  parts: GeminiPart[];
  calls: ParsedCall[];
}

// Lee un turno del modelo. Emite el texto en vivo y junta las partes tal como llegaron.
async function streamRound(
  config: GeminiConfig,
  contents: GeminiContent[],
  declarations: GeminiFunctionDeclaration[],
  deps: GeminiDeps,
  onDelta: (text: string) => void,
  systemPrompt: string,
): Promise<RoundResult> {
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    ...(declarations.length > 0 ? { tools: [{ functionDeclarations: declarations }] } : {}),
  };
  const stream = await openStream(config, body, deps);

  const parts: GeminiPart[] = [];
  for await (const raw of readSseData(stream)) {
    const chunk = parseChunk(raw);
    if (chunk.error) {
      console.error("Gemini devolvió un error dentro del stream");
      throw new GeminiError(GENERIC_MESSAGE);
    }
    if (chunk.promptFeedback?.blockReason) {
      throw new GeminiError("El asistente no puede responder a esa pregunta.");
    }

    for (const candidate of chunk.candidates ?? []) {
      for (const part of candidate.content?.parts ?? []) {
        // El pensamiento del modelo no se muestra, pero se conserva en el turno.
        if (typeof part["text"] === "string" && part["thought"] !== true && part["text"] !== "") {
          onDelta(part["text"]);
        }
        appendPart(parts, part);
      }
    }
  }

  const calls: ParsedCall[] = [];
  for (const part of parts) {
    if (part["functionCall"] === undefined) continue;
    const call = FunctionCallSchema.safeParse(part["functionCall"]);
    if (!call.success) throw new GeminiError(GENERIC_MESSAGE);
    calls.push({ id: call.data.id, name: call.data.name, args: call.data.args ?? {} });
  }
  return { parts, calls };
}

function parseChunk(raw: string) {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new GeminiError(GENERIC_MESSAGE);
  }
  const chunk = ChunkSchema.safeParse(json);
  if (!chunk.success) throw new GeminiError(GENERIC_MESSAGE);
  return chunk.data;
}

const TOOL_STATUSES: readonly AssistantToolStatus[] = AssistantToolStatusSchema.options;

// Resumen de una llamada para la UI. Las lecturas no tienen estado de escritura.
function toolEventFor(tool: McpTool, payload: unknown): AssistantToolEvent {
  if (tool.scope === "lino:read") return { name: tool.name, status: "ok" };

  const record = isRecord(payload) ? payload : {};
  const rawStatus = record["status"];
  const status = TOOL_STATUSES.find((candidate) => candidate === rawStatus) ?? "ok";
  const event: AssistantToolEvent = { name: tool.name, status };
  if (typeof record["summary"] === "string") event.summary = record["summary"];
  if (typeof record["proposalId"] === "string") event.proposalId = record["proposalId"];
  return event;
}

// Ejecuta el turno completo: texto, llamadas a herramientas y vuelta al modelo, hasta MAX_ROUNDS.
export async function runAssistantTurn(input: AssistantTurnInput, deps: GeminiDeps = {}): Promise<AssistantTurnResult> {
  const declarations = input.tools.map(toGeminiDeclaration);
  const systemPrompt = systemPromptFor(input.mode ?? "general");
  const contents: GeminiContent[] = [
    ...input.history.map((message) => ({
      role: message.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: message.content }],
    })),
    { role: "user", parts: [{ text: input.userMessage }] },
  ];

  let text = "";
  const toolCalls: AssistantToolEvent[] = [];
  const onDelta = (delta: string) => {
    text += delta;
    input.onDelta(delta);
  };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { parts, calls } = await streamRound(input.config, contents, declarations, deps, onDelta, systemPrompt);
    if (calls.length === 0) {
      return { text: text.trim() === "" ? FALLBACK_TEXT : text, toolCalls };
    }

    // El turno del modelo va tal cual, con sus firmas, antes de las respuestas de las herramientas.
    contents.push({ role: "model", parts });
    const responses: GeminiPart[] = [];
    for (const call of calls) {
      const tool = input.tools.find((candidate) => candidate.name === call.name);
      const { response, event } = await executeCall(input, tool, call);
      toolCalls.push(event);
      input.onTool(event);
      responses.push({
        functionResponse: call.id ? { id: call.id, name: call.name, response } : { name: call.name, response },
      });
    }
    contents.push({ role: "user", parts: responses });
  }

  throw new GeminiError("El asistente tardó demasiado en responder. Intenta con una pregunta más corta.");
}

async function executeCall(
  input: AssistantTurnInput,
  tool: McpTool | undefined,
  call: ParsedCall,
): Promise<{ response: JsonRecord; event: AssistantToolEvent }> {
  if (!tool) {
    const message = "Esa herramienta no está disponible.";
    return { response: { error: message }, event: { name: call.name, status: "error", summary: message } };
  }
  try {
    const payload = await input.runTool(tool, call.args);
    return { response: isRecord(payload) ? payload : { result: payload }, event: toolEventFor(tool, payload) };
  } catch (error) {
    // El modelo recibe el mensaje seguro de la herramienta, igual que un cliente MCP.
    const message = toolErrorMessage(error);
    return { response: { error: message }, event: { name: tool.name, status: "error", summary: message } };
  }
}

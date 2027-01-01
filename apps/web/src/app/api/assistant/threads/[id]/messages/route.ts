import { NextResponse } from "next/server";
import { ASSISTANT_DEFAULT_TITLE, SendAssistantMessageInputSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { assistantCaller } from "@/server/assistant/caller";
import { type AssistantMode, GeminiError, readGeminiConfig, runAssistantTurn } from "@/server/assistant/gemini";
import { encodeSseEvent } from "@/server/assistant/sse";
import { appendMessage, findThread, listMessages, titleFromMessage, touchThread } from "@/server/assistant/threads";
import { ApiError, errorResponse, unauthorized } from "@/server/errors";
import { parseBody, routeId } from "@/server/http";
import { enabledMcpTools } from "@/server/mcp/registry";
import { runMcpTool } from "@/server/mcp/run-tool";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";
// Límite de Vercel Hobby para una función. Una respuesta con herramientas puede tardar varias rondas.
export const maxDuration = 60;

// Mensajes previos que se envían a Gemini como contexto. Más que esto gasta cuota sin aportar.
const HISTORY_LIMIT = 30;
const GENERIC_STREAM_ERROR = "No pudimos completar la respuesta. Intenta de nuevo.";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Mensaje seguro para el stream. Los errores inesperados no revelan detalles.
function streamErrorMessage(error: unknown): string {
  if (error instanceof GeminiError || error instanceof ApiError) return error.message;
  console.error("Error no controlado en el asistente:", error instanceof Error ? error.message : "desconocido");
  return GENERIC_STREAM_ERROR;
}

// Guarda el mensaje del usuario, corre el asistente y devuelve su respuesta como SSE:
// delta (texto en vivo), tool (herramienta usada), done (mensaje guardado) o error.
// Sin clave de Gemini responde 503 antes de guardar nada.
export async function POST(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("asistente", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const threadId = await routeId(context);
    const input = await parseBody(request, SendAssistantMessageInputSchema);
    // El modo Renta exige el módulo encendido. Con el módulo apagado no existe.
    if (input.mode === "renta" && !isModuleEnabled("renta", process.env)) {
      return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    }
    const mode: AssistantMode = input.mode;
    const config = readGeminiConfig();
    const db = getDb();

    const history = await withUserContext(db, user.id, async (tx) => {
      const thread = await findThread(tx, user.id, threadId);
      const previous = await listMessages(tx, user.id, threadId);
      await appendMessage(tx, user.id, threadId, { role: "user", content: input.content });
      const title = thread.title === ASSISTANT_DEFAULT_TITLE ? titleFromMessage(input.content) : undefined;
      await touchThread(tx, user.id, threadId, title);
      return previous.slice(-HISTORY_LIMIT).map((message) => ({ role: message.role, content: message.content }));
    });

    const tools = enabledMcpTools(process.env);
    const caller = assistantCaller(user.id);
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // Si el cliente se desconectó, encolar falla. Se ignora para que el turno termine y guarde.
        const send = (event: string, data: unknown) => {
          try {
            controller.enqueue(encoder.encode(encodeSseEvent(event, data)));
          } catch {
            // Cliente desconectado.
          }
        };

        try {
          const turn = await runAssistantTurn({
            config,
            tools,
            history,
            userMessage: input.content,
            mode,
            runTool: (tool, args) => runMcpTool(db, tool, caller, args),
            onDelta: (text) => send("delta", { text }),
            onTool: (event) => send("tool", event),
          });

          const message = await withUserContext(db, user.id, async (tx) => {
            const saved = await appendMessage(tx, user.id, threadId, {
              role: "assistant",
              content: turn.text,
              toolCalls: turn.toolCalls,
            });
            await touchThread(tx, user.id, threadId);
            return saved;
          });
          send("done", { message });
        } catch (error) {
          send("error", { message: streamErrorMessage(error) });
        } finally {
          try {
            controller.close();
          } catch {
            // Ya estaba cerrado o cancelado.
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

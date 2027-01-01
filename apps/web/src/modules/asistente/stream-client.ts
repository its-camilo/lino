import {
  AssistantDeltaEventSchema,
  AssistantDoneEventSchema,
  AssistantErrorEventSchema,
  type AssistantMessageDto,
  AssistantToolEventSchema,
  type AssistantToolEvent,
} from "@lino/contracts";
import { ApiClientError } from "@/lib/api-client";

// Cliente del stream SSE de POST /api/assistant/threads/[id]/messages.

export interface AssistantStreamHandlers {
  onDelta: (text: string) => void;
  onTool: (event: AssistantToolEvent) => void;
  onDone: (message: AssistantMessageDto) => void;
  onError: (message: string) => void;
}

// Separa los eventos completos de un buffer. Lo que queda sin terminar vuelve como resto.
export function splitSseFrames(buffer: string): { frames: { event: string; data: string }[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const frames = blocks.flatMap((block) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    return data.length > 0 ? [{ event, data: data.join("\n") }] : [];
  });
  return { frames, rest };
}

// Envía el mensaje y va llamando a los manejadores a medida que llegan los eventos.
// Un error de red o un estado HTTP distinto de 200 lanza ApiClientError con el mensaje del servidor.
// mode "renta" pide las instrucciones de la declaración (solo con MODULE_RENTA activo).
export async function sendAssistantMessage(
  threadId: string,
  content: string,
  handlers: AssistantStreamHandlers,
  mode: "general" | "renta" = "general",
): Promise<void> {
  const response = await fetch(`/api/assistant/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ content, mode }),
    credentials: "same-origin",
  });

  if (!response.ok || !response.body) {
    const data: unknown = await response.json().catch(() => null);
    const record = (typeof data === "object" && data !== null ? data : {}) as { error?: unknown; issues?: unknown };
    const message = typeof record.error === "string" ? record.error : "Algo salió mal. Intenta de nuevo.";
    const issues = Array.isArray(record.issues) ? record.issues.filter((i): i is string => typeof i === "string") : [];
    throw new ApiClientError(message, response.status, issues);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { frames, rest } = splitSseFrames(buffer);
    buffer = rest;
    for (const frame of frames) dispatch(frame, handlers);
  }

  buffer += decoder.decode();
  const last = splitSseFrames(`${buffer}\n\n`);
  for (const frame of last.frames) dispatch(frame, handlers);
}

function dispatch(frame: { event: string; data: string }, handlers: AssistantStreamHandlers): void {
  let payload: unknown;
  try {
    payload = JSON.parse(frame.data);
  } catch {
    return;
  }

  switch (frame.event) {
    case "delta": {
      const parsed = AssistantDeltaEventSchema.safeParse(payload);
      if (parsed.success) handlers.onDelta(parsed.data.text);
      return;
    }
    case "tool": {
      const parsed = AssistantToolEventSchema.safeParse(payload);
      if (parsed.success) handlers.onTool(parsed.data);
      return;
    }
    case "done": {
      const parsed = AssistantDoneEventSchema.safeParse(payload);
      if (parsed.success) handlers.onDone(parsed.data.message);
      return;
    }
    case "error": {
      const parsed = AssistantErrorEventSchema.safeParse(payload);
      if (parsed.success) handlers.onError(parsed.data.message);
      return;
    }
    default:
      return;
  }
}

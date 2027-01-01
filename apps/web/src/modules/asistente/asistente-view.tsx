"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AssistantMessageDto, AssistantThreadDto, AssistantToolEvent } from "@lino/contracts";
import {
  createAssistantThread,
  deleteAssistantThread,
  errorText,
  getAssistantThread,
  listAssistantThreads,
} from "@/lib/api-client";
import { ASSISTANT_STATUS_LABELS, assistantToolLabel } from "@/lib/labels";
import { sendAssistantMessage } from "./stream-client";

const SUGGESTIONS = ["¿Cómo varió mi saldo este mes?", "Resumen de mis cuentas", "Registrar un gasto"];
const RENTA_SUGGESTIONS = [
  "¿Estoy obligado a declarar este año?",
  "¿Qué pendientes de renta me faltan?",
  "Explícame la comparación patrimonial",
];
const DISCLAIMER = "Informativo, no es asesoría financiera. Lino nunca mueve dinero.";
const RENTA_DISCLAIMER_NOTE =
  "Modo Renta: borrador de apoyo para revisar con un contador. Lino no presenta declaraciones ante la DIAN.";
type ChatMode = "general" | "renta";

interface ChatMessage {
  key: string;
  role: "user" | "assistant";
  content: string;
  toolCalls: AssistantToolEvent[];
  // streaming: llegando. failed: no terminó bien. done: completo.
  status: "streaming" | "done" | "failed";
}

function fromServer(message: AssistantMessageDto): ChatMessage {
  return {
    key: message.id,
    role: message.role,
    content: message.content,
    toolCalls: message.toolCalls ?? [],
    status: "done",
  };
}

export function AsistenteView({ rentaEnabled }: { rentaEnabled: boolean }) {
  // Los parámetros de entrada se leen al montar: ?modo=renta y ?pregunta= precargan la pregunta sin enviarla.
  const params = useSearchParams();
  const [mode, setMode] = useState<ChatMode>(() =>
    rentaEnabled && params.get("modo") === "renta" ? "renta" : "general",
  );
  const [threads, setThreads] = useState<AssistantThreadDto[] | null>(null);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState(() => params.get("pregunta")?.slice(0, 4000) ?? "");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);

  const refreshThreads = useCallback(async () => {
    try {
      setThreads(await listAssistantThreads());
      setThreadsError(null);
    } catch (err) {
      setThreadsError(errorText(err));
    }
  }, []);

  const openThread = useCallback(async (id: string) => {
    setActiveId(id);
    setNotice(null);
    try {
      const detail = await getAssistantThread(id);
      setMessages(detail.messages.map(fromServer));
    } catch (err) {
      setNotice(errorText(err));
    }
  }, []);

  // Al entrar se abre la conversación más reciente, si hay alguna.
  useEffect(() => {
    let cancelled = false;
    listAssistantThreads()
      .then((list) => {
        if (cancelled) return;
        setThreads(list);
        setThreadsError(null);
        const [latest] = list;
        if (latest) void openThread(latest.id);
      })
      .catch((err: unknown) => {
        if (!cancelled) setThreadsError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [openThread]);

  // Sigue el final de la conversación mientras llega el texto.
  useEffect(() => {
    const node = messagesRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages]);

  const startNew = () => {
    setActiveId(null);
    setMessages([]);
    setNotice(null);
    setDraft("");
  };

  const removeThread = async (thread: AssistantThreadDto) => {
    if (!window.confirm(`¿Borrar la conversación "${thread.title}"? No se puede deshacer.`)) return;
    setNotice(null);
    try {
      await deleteAssistantThread(thread.id);
      if (activeId === thread.id) startNew();
      await refreshThreads();
    } catch (err) {
      setNotice(errorText(err));
    }
  };

  const send = async (text: string) => {
    const content = text.trim();
    if (content === "" || sending) return;

    const userKey = crypto.randomUUID();
    const assistantKey = crypto.randomUUID();
    // Si el stream no arranca, el mensaje no llegó al servidor y se devuelve al cuadro de texto.
    let started = false;
    setSending(true);
    setNotice(null);
    setDraft("");

    const patchAssistant = (update: (message: ChatMessage) => ChatMessage) => {
      setMessages((prev) => prev.map((message) => (message.key === assistantKey ? update(message) : message)));
    };

    try {
      let threadId = activeId;
      if (threadId === null) {
        const created = await createAssistantThread();
        threadId = created.id;
        setActiveId(created.id);
      }

      setMessages((prev) => [
        ...prev,
        { key: userKey, role: "user", content, toolCalls: [], status: "done" },
        { key: assistantKey, role: "assistant", content: "", toolCalls: [], status: "streaming" },
      ]);

      await sendAssistantMessage(
        threadId,
        content,
        {
          onDelta: (text) => {
            started = true;
            patchAssistant((message) => ({ ...message, content: message.content + text }));
          },
          onTool: (event) => {
            started = true;
            patchAssistant((message) => ({ ...message, toolCalls: [...message.toolCalls, event] }));
          },
          onDone: (message) => {
            started = true;
            setMessages((prev) => prev.map((item) => (item.key === assistantKey ? fromServer(message) : item)));
          },
          onError: (message) => {
            started = true;
            patchAssistant((current) => ({ ...current, content: message, status: "failed" }));
          },
        },
        mode,
      );

      // Si el stream se cerró sin done ni error, la respuesta quedó a medias.
      patchAssistant((message) =>
        message.status === "streaming"
          ? { ...message, status: "failed", content: message.content || "No llegó la respuesta. Intenta de nuevo." }
          : message,
      );
    } catch (err) {
      if (started) {
        patchAssistant((message) => ({ ...message, status: "failed" }));
      } else {
        setMessages((prev) => prev.filter((message) => message.key !== userKey && message.key !== assistantKey));
        setDraft(content);
      }
      setNotice(errorText(err));
    } finally {
      setSending(false);
      await refreshThreads();
    }
  };

  const onComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter envía. Shift+Enter, o confirmar texto con IME, no.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft);
    }
  };

  return (
    <>
      <header className="page-header">
        <h1>Asistente</h1>
        {rentaEnabled ? (
          <div className="segmented" role="group" aria-label="Modo del asistente">
            <button type="button" aria-pressed={mode === "general"} onClick={() => setMode("general")} disabled={sending}>
              General
            </button>
            <button type="button" aria-pressed={mode === "renta"} onClick={() => setMode("renta")} disabled={sending}>
              Renta
            </button>
          </div>
        ) : null}
      </header>

      <div className="assistant">
        <section className="card assistant-sidebar" aria-label="Conversaciones">
          <button type="button" className="btn btn-primary btn-block" onClick={startNew} disabled={sending}>
            Nueva conversación
          </button>

          {threadsError ? <p className="error-text" role="alert">{threadsError}</p> : null}
          {threads === null && !threadsError ? <p className="muted">Cargando conversaciones…</p> : null}
          {threads !== null && threads.length === 0 ? <p className="muted">Aún no tienes conversaciones.</p> : null}

          {threads !== null && threads.length > 0 ? (
            <ul className="assistant-threads">
              {threads.map((thread) => {
                const active = thread.id === activeId;
                return (
                  <li key={thread.id} className="assistant-thread-row">
                    <button
                      type="button"
                      className="assistant-thread"
                      aria-current={active ? "true" : undefined}
                      onClick={() => void openThread(thread.id)}
                      disabled={sending}
                    >
                      {thread.title}
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      onClick={() => void removeThread(thread)}
                      disabled={sending}
                      aria-label={`Borrar ${thread.title}`}
                    >
                      Borrar
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section className="card assistant-chat" aria-label="Conversación con el asistente">
          <div className="assistant-messages" ref={messagesRef} aria-live="polite">
            {messages.length === 0 ? (
              <div className="assistant-empty">
                <h2>¿En qué te ayudo?</h2>
                <p className="muted">
                  {mode === "renta"
                    ? "Pregunta por tu declaración, o pide resolver un pendiente de renta."
                    : "Pregunta por tus cuentas o tu análisis, o pide registrar un movimiento."}
                </p>
                <div className="assistant-suggestions">
                  {(mode === "renta" ? RENTA_SUGGESTIONS : SUGGESTIONS).map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="btn btn-small"
                      onClick={() => void send(suggestion)}
                      disabled={sending}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((message) => <MessageBubble key={message.key} message={message} />)
            )}
          </div>

          {notice ? <p className="error-text assistant-notice" role="alert">{notice}</p> : null}

          <form
            className="assistant-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              className="input assistant-input"
              rows={2}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onComposerKey}
              placeholder="Escribe tu pregunta…"
              aria-label="Mensaje para el asistente"
              maxLength={4000}
            />
            <button type="submit" className="btn btn-primary" disabled={sending || draft.trim() === ""}>
              {sending ? "Enviando…" : "Enviar"}
            </button>
          </form>
          <p className="assistant-disclaimer">{mode === "renta" ? RENTA_DISCLAIMER_NOTE : DISCLAIMER}</p>
        </section>
      </div>
    </>
  );
}

function MessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === "user";
  return (
    <div className={`assistant-row ${isUser ? "is-user" : "is-assistant"}`}>
      <div className={`assistant-bubble ${isUser ? "is-user" : "is-assistant"}`}>
        <p className="assistant-text">
          {message.content === "" && message.status === "streaming" ? "Pensando…" : message.content}
        </p>
        {message.toolCalls.length > 0 ? <ToolCards calls={message.toolCalls} /> : null}
      </div>
    </div>
  );
}

function ToolCards({ calls }: { calls: AssistantToolEvent[] }) {
  return (
    <ul className="assistant-tools" aria-label="Herramientas usadas">
      {calls.map((call, index) => (
        <li key={`${call.name}-${index}`} className={`assistant-tool is-${call.status}`}>
          <span className="assistant-tool-name">{assistantToolLabel(call.name)}</span>
          <span className="assistant-tool-status">{ASSISTANT_STATUS_LABELS[call.status]}</span>
          {call.summary ? <span className="assistant-tool-summary">{call.summary}</span> : null}
          {call.proposalId ? (
            <Link href="/perfil" className="assistant-tool-link">
              Revisar en Perfil → Pendientes
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

import { and, asc, desc, eq } from "drizzle-orm";
import {
  ASSISTANT_DEFAULT_TITLE,
  type AssistantMessageDto,
  AssistantToolEventSchema,
  type AssistantThreadDto,
  type AssistantToolEvent,
  z,
} from "@lino/contracts";
import { assistantMessages, assistantThreads, type DbTransaction } from "@lino/db";
import { ApiError } from "../errors";

// Conversaciones y mensajes del asistente. Cada consulta filtra por userId además de RLS.

const THREAD_LIST_LIMIT = 100;
const TITLE_MAX_CHARS = 60;

type ThreadRow = typeof assistantThreads.$inferSelect;
type MessageRow = typeof assistantMessages.$inferSelect;

const ToolCallsSchema = z.array(AssistantToolEventSchema);

export function toThreadDto(row: ThreadRow): AssistantThreadDto {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toMessageDto(row: MessageRow): AssistantMessageDto {
  // jsonb solo entra por appendMessage, que guarda la lista validada. Aun así se revalida al leer.
  const toolCalls = ToolCallsSchema.safeParse(row.toolCallsJson);
  return {
    id: row.id,
    role: row.role as AssistantMessageDto["role"],
    content: row.content,
    toolCalls: toolCalls.success ? toolCalls.data : null,
    createdAt: row.createdAt.toISOString(),
  };
}

// Primer mensaje del usuario como título: una línea, con corte y puntos suspensivos.
export function titleFromMessage(content: string): string {
  const oneLine = content.replace(/\s+/g, " ").trim();
  if (oneLine.length <= TITLE_MAX_CHARS) return oneLine;
  return `${oneLine.slice(0, TITLE_MAX_CHARS - 1).trimEnd()}…`;
}

export async function listThreads(tx: DbTransaction, userId: string): Promise<AssistantThreadDto[]> {
  const rows = await tx
    .select()
    .from(assistantThreads)
    .where(eq(assistantThreads.userId, userId))
    .orderBy(desc(assistantThreads.updatedAt))
    .limit(THREAD_LIST_LIMIT);
  return rows.map(toThreadDto);
}

export async function createThread(tx: DbTransaction, userId: string, title?: string): Promise<AssistantThreadDto> {
  const [row] = await tx
    .insert(assistantThreads)
    .values({ userId, title: title ?? ASSISTANT_DEFAULT_TITLE })
    .returning();
  if (!row) throw new Error("La inserción de la conversación no devolvió filas");
  return toThreadDto(row);
}

// Conversación del usuario, o 404. Un id ajeno responde igual que uno que no existe.
export async function findThread(tx: DbTransaction, userId: string, threadId: string): Promise<ThreadRow> {
  const [row] = await tx
    .select()
    .from(assistantThreads)
    .where(and(eq(assistantThreads.id, threadId), eq(assistantThreads.userId, userId)))
    .limit(1);
  if (!row) throw new ApiError(404, "Conversación no encontrada");
  return row;
}

export async function listMessages(tx: DbTransaction, userId: string, threadId: string): Promise<AssistantMessageDto[]> {
  const rows = await tx
    .select()
    .from(assistantMessages)
    .where(and(eq(assistantMessages.threadId, threadId), eq(assistantMessages.userId, userId)))
    .orderBy(asc(assistantMessages.createdAt));
  return rows.map(toMessageDto);
}

export async function deleteThread(tx: DbTransaction, userId: string, threadId: string): Promise<void> {
  const deleted = await tx
    .delete(assistantThreads)
    .where(and(eq(assistantThreads.id, threadId), eq(assistantThreads.userId, userId)))
    .returning({ id: assistantThreads.id });
  if (deleted.length === 0) throw new ApiError(404, "Conversación no encontrada");
}

export interface NewMessage {
  role: AssistantMessageDto["role"];
  content: string;
  toolCalls?: AssistantToolEvent[];
}

export async function appendMessage(
  tx: DbTransaction,
  userId: string,
  threadId: string,
  message: NewMessage,
): Promise<AssistantMessageDto> {
  const [row] = await tx
    .insert(assistantMessages)
    .values({
      userId,
      threadId,
      role: message.role,
      content: message.content,
      toolCallsJson: message.toolCalls && message.toolCalls.length > 0 ? message.toolCalls : null,
    })
    .returning();
  if (!row) throw new Error("La inserción del mensaje no devolvió filas");
  return toMessageDto(row);
}

// Marca la conversación como usada. Si se da title, también la renombra.
export async function touchThread(tx: DbTransaction, userId: string, threadId: string, title?: string): Promise<void> {
  await tx
    .update(assistantThreads)
    .set({ updatedAt: new Date(), ...(title === undefined ? {} : { title }) })
    .where(and(eq(assistantThreads.id, threadId), eq(assistantThreads.userId, userId)));
}

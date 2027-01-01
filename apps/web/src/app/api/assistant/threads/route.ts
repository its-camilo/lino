import { NextResponse } from "next/server";
import { CreateAssistantThreadInputSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { ApiError, errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { createThread, listThreads } from "@/server/assistant/threads";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Crear una conversación no exige cuerpo: sin JSON, el título es el por defecto.
async function readOptionalBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "El cuerpo debe ser JSON válido");
  }
}

// Conversaciones del asistente del usuario, de la más reciente a la más antigua.
export async function GET(request: Request) {
  try {
    if (!isModuleEnabled("asistente", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const threads = await withUserContext(getDb(), user.id, (tx) => listThreads(tx, user.id));
    return NextResponse.json(threads);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isModuleEnabled("asistente", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = parseValue(await readOptionalBody(request), CreateAssistantThreadInputSchema);
    const thread = await withUserContext(getDb(), user.id, (tx) => createThread(tx, user.id, input.title));
    return NextResponse.json(thread, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { routeId } from "@/server/http";
import { deleteThread, findThread, listMessages, toThreadDto } from "@/server/assistant/threads";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Detalle de una conversación y sus mensajes, del más antiguo al más reciente.
export async function GET(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("asistente", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const detail = await withUserContext(getDb(), user.id, async (tx) => {
      const thread = await findThread(tx, user.id, id);
      const messages = await listMessages(tx, user.id, id);
      return { thread: toThreadDto(thread), messages };
    });
    return NextResponse.json(detail);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("asistente", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    await withUserContext(getDb(), user.id, (tx) => deleteThread(tx, user.id, id));
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return errorResponse(error);
  }
}

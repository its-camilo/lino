import { NextResponse } from "next/server";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { routeId } from "@/server/http";
import { approvePendingWrite } from "@/server/pending-writes";
import { findEnabledWriteTool } from "@/server/mcp/registry";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Confirma una propuesta: ejecuta la escritura guardada con su clave y su actor original.
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const outcome = await withUserContext(getDb(), user.id, (tx) =>
      approvePendingWrite(tx, user.id, id, (name) => findEnabledWriteTool(name, process.env)),
    );
    return NextResponse.json(outcome);
  } catch (error) {
    return errorResponse(error);
  }
}

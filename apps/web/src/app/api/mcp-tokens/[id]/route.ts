import { NextResponse } from "next/server";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { routeId } from "@/server/http";
import { revokeMcpToken } from "@/server/mcp-tokens";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Revocar es permanente: el token deja de autenticar en /api/mcp.
export async function DELETE(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const revoked = await withUserContext(getDb(), user.id, (tx) => revokeMcpToken(tx, user.id, id));
    return NextResponse.json(revoked);
  } catch (error) {
    return errorResponse(error);
  }
}

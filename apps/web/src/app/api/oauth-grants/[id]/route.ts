import { NextResponse } from "next/server";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { routeId } from "@/server/http";
import { revokeOAuthGrant } from "@/server/oauth/grants";
import { getSessionUser } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Revoca la aplicación: su grant y todos sus tokens dejan de funcionar de inmediato.
export async function DELETE(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const revoked = await withUserContext(getDb(), user.id, (tx) => revokeOAuthGrant(tx, user.id, id));
    return NextResponse.json(revoked);
  } catch (error) {
    return errorResponse(error);
  }
}

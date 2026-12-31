import { NextResponse } from "next/server";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { listOAuthGrants } from "@/server/oauth/grants";
import { getSessionUser } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Aplicaciones conectadas con OAuth del usuario con sesión.
export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const grants = await withUserContext(getDb(), user.id, (tx) => listOAuthGrants(tx, user.id));
    return NextResponse.json(grants);
  } catch (error) {
    return errorResponse(error);
  }
}

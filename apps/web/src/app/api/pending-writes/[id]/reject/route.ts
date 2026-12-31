import { NextResponse } from "next/server";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { routeId } from "@/server/http";
import { rejectPendingWrite } from "@/server/pending-writes";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Rechaza una propuesta. Los saldos no cambian.
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const proposal = await withUserContext(getDb(), user.id, (tx) => rejectPendingWrite(tx, id));
    return NextResponse.json(proposal);
  } catch (error) {
    return errorResponse(error);
  }
}

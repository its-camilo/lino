import { NextResponse } from "next/server";
import { ListPendingWritesQuerySchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { listPendingWrites } from "@/server/pending-writes";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const params = new URL(request.url).searchParams;
    const query = parseValue({ status: params.get("status") ?? undefined }, ListPendingWritesQuerySchema);
    const proposals = await withUserContext(getDb(), user.id, (tx) => listPendingWrites(tx, query.status));
    return NextResponse.json(proposals);
  } catch (error) {
    return errorResponse(error);
  }
}

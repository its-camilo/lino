import { NextResponse } from "next/server";
import { ListAuditLogsQuerySchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { listAuditLogs } from "@/server/audit";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Bitácora del usuario. includeReverted=false oculta las entradas ya revertidas.
export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const params = new URL(request.url).searchParams;
    const query = parseValue(
      { limit: params.get("limit") ?? undefined, includeReverted: params.get("includeReverted") !== "false" },
      ListAuditLogsQuerySchema,
    );
    const entries = await withUserContext(getDb(), user.id, (tx) => listAuditLogs(tx, query));
    return NextResponse.json(entries);
  } catch (error) {
    return errorResponse(error);
  }
}

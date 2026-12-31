import { NextResponse } from "next/server";
import { RevertAuditEntryInputSchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { revertAuditEntry } from "@/server/audit-revert";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody, routeId } from "@/server/http";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const RevertBodySchema = RevertAuditEntryInputSchema.omit({ auditId: true });

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const body = await parseBody(request, RevertBodySchema);
    const { result, replayed, auditLogId } = await withUserContext(getDb(), user.id, (tx) =>
      revertAuditEntry(tx, user.id, id, body.idempotencyKey),
    );
    return NextResponse.json({ result, replayed, auditLogId }, { status: replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

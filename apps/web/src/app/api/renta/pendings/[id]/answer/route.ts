import { NextResponse } from "next/server";
import { AnswerTaxPendingInputSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody, routeId } from "@/server/http";
import { answerTaxPending } from "@/server/renta";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Resuelve o descarta un pendiente. Exige idempotencyKey: un reintento no duplica nada.
export async function POST(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("renta", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const body = await parseBody(request, AnswerTaxPendingInputSchema);
    const { result, replayed, auditLogId } = await withUserContext(getDb(), user.id, (tx) =>
      answerTaxPending(tx, user.id, id, body, { actorType: "ui", actorLabel: "web" }),
    );
    return NextResponse.json({ result, replayed, auditLogId }, { status: replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { ClassifyTransactionInputSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody, routeId } from "@/server/http";
import { classifyTransaction } from "@/server/renta";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// Clasifica un movimiento para Renta. Queda en la bitácora como edición de movimiento, y se puede revertir.
export async function POST(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("renta", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await routeId(context);
    const body = await parseBody(request, ClassifyTransactionInputSchema);
    const { result, replayed, auditLogId } = await withUserContext(getDb(), user.id, (tx) =>
      classifyTransaction(tx, user.id, id, body, new Date().toISOString()),
    );
    return NextResponse.json({ result, replayed, auditLogId }, { status: replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

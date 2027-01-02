import { NextResponse } from "next/server";
import { DeleteCreditScoreInputSchema, IdSchema, UpdateCreditScoreInputSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { deleteCreditScore, upsertCreditScore } from "@/server/credit-scores";
import { ApiError, errorResponse, unauthorized } from "@/server/errors";
import { parseBody, parseValue } from "@/server/http";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function creditScoreId(context: RouteContext): Promise<string> {
  const { id } = await context.params;
  const parsed = IdSchema.safeParse(id);
  if (!parsed.success) throw new ApiError(404, "Registro de puntaje no encontrado");
  return parsed.data;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("analisis", process.env)) {
      return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    }
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await creditScoreId(context);
    const body = await parseBody(request, UpdateCreditScoreInputSchema);
    const { result } = await withUserContext(getDb(), user.id, (tx) => upsertCreditScore(tx, user.id, { ...body, id }));
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

// Borrar es definitivo. La clave de idempotencia va en el cuerpo, como en el resto de escrituras DELETE.
export async function DELETE(request: Request, context: RouteContext) {
  try {
    if (!isModuleEnabled("analisis", process.env)) {
      return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    }
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await creditScoreId(context);
    const raw = await request.json().catch(() => ({}));
    const body = parseValue(raw, DeleteCreditScoreInputSchema);
    const { result } = await withUserContext(getDb(), user.id, (tx) =>
      deleteCreditScore(tx, user.id, { id, idempotencyKey: body.idempotencyKey }),
    );
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

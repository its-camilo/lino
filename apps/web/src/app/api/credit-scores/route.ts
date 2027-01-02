import { NextResponse } from "next/server";
import { CreateCreditScoreInputSchema, CreditScoreSummaryDtoSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { listCreditScores, upsertCreditScore } from "@/server/credit-scores";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Puntaje crediticio orientativo (Análisis). Con el módulo apagado responde 404.
export async function GET(request: Request) {
  try {
    if (!isModuleEnabled("analisis", process.env)) {
      return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    }
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const body = await withUserContext(getDb(), user.id, (tx) => listCreditScores(tx, user.id));
    return NextResponse.json(CreditScoreSummaryDtoSchema.parse(body));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isModuleEnabled("analisis", process.env)) {
      return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    }
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = await parseBody(request, CreateCreditScoreInputSchema);
    const { result, replayed } = await withUserContext(getDb(), user.id, (tx) => upsertCreditScore(tx, user.id, input));
    return NextResponse.json(result, { status: replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

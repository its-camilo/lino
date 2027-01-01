import { NextResponse } from "next/server";
import { AnalysisQuerySchema, AnalysisResponseSchema, NativeCurrencySchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { buildAnalysis } from "@/server/analysis";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { getSessionUser } from "@/server/session";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

// Variación explicada del periodo (M4). Con el módulo apagado responde 404 y no revela nada.
export async function GET(request: Request) {
  try {
    if (!isModuleEnabled("analisis", process.env)) {
      return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    }

    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const query = parseValue(Object.fromEntries(new URL(request.url).searchParams), AnalysisQuerySchema);
    const body = await withUserContext(getDb(), user.id, async (tx) => {
      const settings = await getSettings(tx, user.id, { name: user.name, image: user.image });
      const nativeCurrency = NativeCurrencySchema.parse(settings.nativeCurrency);
      return buildAnalysis(tx, user.id, query, nativeCurrency, new Date().toISOString());
    });
    return NextResponse.json(AnalysisResponseSchema.parse(body));
  } catch (error) {
    return errorResponse(error);
  }
}

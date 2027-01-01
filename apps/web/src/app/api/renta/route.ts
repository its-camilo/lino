import { NextResponse } from "next/server";
import { RentaDraftResponseSchema, RentaYearQuerySchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { defaultTaxYear, getRentaDraft } from "@/server/renta";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Borrador 210 del año, exógena propia y pendientes. Sincroniza pendientes. Con MODULE_RENTA apagado responde 404.
export async function GET(request: Request) {
  try {
    if (!isModuleEnabled("renta", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const query = parseValue(Object.fromEntries(new URL(request.url).searchParams), RentaYearQuerySchema);
    const now = new Date().toISOString();
    const year = query.year ?? defaultTaxYear(now);
    const body = await getRentaDraft(getDb(), user.id, year, now);
    return NextResponse.json(RentaDraftResponseSchema.parse(body));
  } catch (error) {
    return errorResponse(error);
  }
}

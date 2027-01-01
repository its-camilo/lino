import { NextResponse } from "next/server";
import { TaxPendingsQuerySchema, TaxPendingsResponseSchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { countOpenTaxPendings, listTaxPendings } from "@/server/renta";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Pendientes de Renta. Sin year, devuelve los de todos los años.
export async function GET(request: Request) {
  try {
    if (!isModuleEnabled("renta", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const query = parseValue(Object.fromEntries(new URL(request.url).searchParams), TaxPendingsQuerySchema);
    const body = await withUserContext(getDb(), user.id, async (tx) => ({
      openCount: await countOpenTaxPendings(tx, user.id),
      items: await listTaxPendings(tx, user.id, { year: query.year, status: query.status }),
    }));
    return NextResponse.json(TaxPendingsResponseSchema.parse(body));
  } catch (error) {
    return errorResponse(error);
  }
}

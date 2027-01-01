import { NextResponse } from "next/server";
import { RentaExportQuerySchema } from "@lino/contracts";
import { isModuleEnabled } from "@lino/core";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { buildRentaCsv } from "@/server/renta-csv";
import { getRentaDraft } from "@/server/renta";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Exporta el borrador y la exógena propia en CSV para el contador.
export async function GET(request: Request) {
  try {
    if (!isModuleEnabled("renta", process.env)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const query = parseValue(Object.fromEntries(new URL(request.url).searchParams), RentaExportQuerySchema);
    const draft = await getRentaDraft(getDb(), user.id, query.year, new Date().toISOString());
    return new Response(buildRentaCsv(draft), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="lino-renta-${query.year}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

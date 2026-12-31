import { NextResponse } from "next/server";
import { NativeCurrencySchema, OverviewQuerySchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { buildOverview } from "@/server/overview";
import { getSessionUser } from "@/server/session";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const query = parseValue(Object.fromEntries(new URL(request.url).searchParams), OverviewQuerySchema);
    const body = await withUserContext(getDb(), user.id, async (tx) => {
      const settings = await getSettings(tx, user.id, { name: user.name, image: user.image });
      const nativeCurrency = NativeCurrencySchema.parse(settings.nativeCurrency);
      return buildOverview(tx, user.id, query, nativeCurrency, new Date().toISOString());
    });
    return NextResponse.json(body);
  } catch (error) {
    return errorResponse(error);
  }
}

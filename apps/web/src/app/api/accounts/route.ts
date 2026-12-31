import { NextResponse } from "next/server";
import { CreateAccountInputSchema, CurrencyCodeSchema } from "@lino/contracts";
import { bogotaDate } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { buildAccountsResponse, createAccount, listActiveAccounts } from "@/server/accounts";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { loadFxRates } from "@/server/fx";
import { getSessionUser } from "@/server/session";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const today = bogotaDate(new Date().toISOString());
    const body = await withUserContext(getDb(), user.id, async (tx) => {
      const settings = await getSettings(tx, user.id, { name: user.name, image: user.image });
      const rates = await loadFxRates(tx, today);
      const nativeCurrency = CurrencyCodeSchema.parse(settings.nativeCurrency);
      return buildAccountsResponse(await listActiveAccounts(tx, user.id), rates, nativeCurrency);
    });
    return NextResponse.json(body);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = await parseBody(request, CreateAccountInputSchema);
    const { result, replayed } = await withUserContext(getDb(), user.id, (tx) =>
      createAccount(tx, user.id, input),
    );
    return NextResponse.json(result, { status: replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

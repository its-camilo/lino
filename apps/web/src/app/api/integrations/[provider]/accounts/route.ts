import { NextResponse } from "next/server";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { providerFrom, type ProviderRouteContext } from "@/server/integrations/route-helpers";
import { listSyncedAccounts } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Portafolios sincronizados de un proveedor, para renombrarlos en Perfil.
export async function GET(request: Request, context: ProviderRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const accounts = await listSyncedAccounts(getDb(), user.id, provider);
    return NextResponse.json(accounts, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

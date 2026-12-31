import { NextResponse } from "next/server";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { optionalIdempotencyKey, providerFrom, type ProviderRouteContext } from "@/server/integrations/route-helpers";
import { syncIntegration, UI_ACTOR } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Sincroniza ahora. Lee al proveedor y reemplaza sus cuentas y holdings en Lino.
export async function POST(request: Request, context: ProviderRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const key = await optionalIdempotencyKey(request);
    const { result } = await syncIntegration(getDb(), user.id, provider, key, UI_ACTOR);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

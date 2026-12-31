import { NextResponse } from "next/server";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { listIntegrationStatus } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Estado de Binance e IBKR. Nunca devuelve secretos ni claves completas.
export async function GET(request: Request) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const statuses = await listIntegrationStatus(getDb(), user.id);
    return NextResponse.json(statuses, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

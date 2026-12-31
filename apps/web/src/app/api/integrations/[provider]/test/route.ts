import { NextResponse } from "next/server";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { providerFrom, type ProviderRouteContext } from "@/server/integrations/route-helpers";
import { previewIntegration } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Lee saldos con las credenciales guardadas y los devuelve. No guarda nada en Lino.
export async function POST(request: Request, context: ProviderRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const preview = await previewIntegration(getDb(), user.id, provider);
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

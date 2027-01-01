import { NextResponse } from "next/server";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { optionalIdempotencyKey, providerFrom, type ProviderRouteContext } from "@/server/integrations/route-helpers";
import { toIntegrationPreview } from "@/server/integrations/preview";
import { syncIntegration, UI_ACTOR } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";
import type { IntegrationPreviewDto } from "@/lib/dto";

export const dynamic = "force-dynamic";

// Sincroniza ahora. Lee al proveedor y reemplaza sus cuentas y holdings en Lino.
// La respuesta incluye los saldos de esa misma lectura (`preview`), sin llamar de nuevo al proveedor.
// En un reintento idempotente `preview` es null: no hay lectura nueva que mostrar.
export async function POST(request: Request, context: ProviderRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const key = await optionalIdempotencyKey(request);
    const captured: { preview: IntegrationPreviewDto | null } = { preview: null };
    const { result } = await syncIntegration(getDb(), user.id, provider, key, UI_ACTOR, {}, (snapshot) => {
      captured.preview = toIntegrationPreview(snapshot);
    });
    return NextResponse.json({ ...result, preview: captured.preview }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { DeleteIntegrationInputSchema, SaveBinanceInputSchema, SaveIbkrInputSchema } from "@lino/contracts";
import { getDb } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { providerFrom, type ProviderRouteContext } from "@/server/integrations/route-helpers";
import { deleteIntegration, saveIntegration, UI_ACTOR } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Guarda o reemplaza las credenciales. Lino verifica la clave antes de cifrarla.
// La respuesta incluye solo el estado (últimos 4 caracteres), nunca el secreto.
export async function PUT(request: Request, context: ProviderRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const input =
      provider === "binance"
        ? { provider, body: await parseBody(request, SaveBinanceInputSchema) }
        : { provider, body: await parseBody(request, SaveIbkrInputSchema) };

    const { result } = await saveIntegration(getDb(), user.id, input, UI_ACTOR);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

// Borra las credenciales y archiva las cuentas sincronizadas con su último saldo.
export async function DELETE(request: Request, context: ProviderRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const body = await parseBody(request, DeleteIntegrationInputSchema);
    const { result } = await deleteIntegration(getDb(), user.id, provider, body.idempotencyKey, UI_ACTOR);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

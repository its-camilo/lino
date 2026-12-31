import { NextResponse } from "next/server";
import { IdSchema, RenameIntegrationAccountInputSchema } from "@lino/contracts";
import { getDb } from "@lino/db";
import { ApiError, errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { assertIntegrationsEnabled } from "@/server/integrations/guard";
import { providerFrom, type ProviderRouteContext } from "@/server/integrations/route-helpers";
import { renameSyncedAccount, UI_ACTOR } from "@/server/integrations/service";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface AccountRouteContext extends ProviderRouteContext {
  params: Promise<{ provider: string; id: string }>;
}

// Cambia el nombre visible de un portafolio. No cambia su referencia externa ni sus saldos.
export async function PATCH(request: Request, context: AccountRouteContext) {
  try {
    assertIntegrationsEnabled();
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const provider = await providerFrom(context);
    const { id } = await context.params;
    const accountId = IdSchema.safeParse(id);
    if (!accountId.success) throw new ApiError(404, "No encontramos ese portafolio sincronizado");

    const body = await parseBody(request, RenameIntegrationAccountInputSchema);
    const { result } = await renameSyncedAccount(getDb(), user.id, provider, accountId.data, body, UI_ACTOR);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { ReorderAccountsInputSchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { reorderAccounts } from "@/server/accounts";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

// Fija el orden de las cuentas activas de un nivel (parentId null: las raíces).
export async function POST(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = await parseBody(request, ReorderAccountsInputSchema);
    const { result } = await withUserContext(getDb(), user.id, (tx) => reorderAccounts(tx, user.id, input));
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

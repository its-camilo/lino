import { NextResponse } from "next/server";
import { CreateMcpTokenInputSchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { createMcpToken, listMcpTokens } from "@/server/mcp-tokens";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const tokens = await withUserContext(getDb(), user.id, (tx) => listMcpTokens(tx));
    return NextResponse.json(tokens);
  } catch (error) {
    return errorResponse(error);
  }
}

// El token en claro viaja solo en esta respuesta. Por eso no se guarda en caché.
export async function POST(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = await parseBody(request, CreateMcpTokenInputSchema);
    const created = await withUserContext(getDb(), user.id, (tx) => createMcpToken(tx, user.id, input));
    return NextResponse.json(created, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

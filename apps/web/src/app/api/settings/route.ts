import { NextResponse } from "next/server";
import { UpdateUserSettingsInputSchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody } from "@/server/http";
import { getSessionUser } from "@/server/session";
import { getSettings, updateSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const body = await withUserContext(getDb(), user.id, (tx) =>
      getSettings(tx, user.id, { name: user.name, image: user.image }),
    );
    return NextResponse.json(body);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = await parseBody(request, UpdateUserSettingsInputSchema);
    const { result } = await withUserContext(getDb(), user.id, (tx) =>
      updateSettings(tx, user.id, { name: user.name, image: user.image }, input),
    );
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

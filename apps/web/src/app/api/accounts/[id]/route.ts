import { NextResponse } from "next/server";
import { ArchiveAccountInputSchema, IdSchema, UpdateAccountInputSchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { archiveAccount, updateAccount } from "@/server/accounts";
import { ApiError, errorResponse, unauthorized } from "@/server/errors";
import { parseValue } from "@/server/http";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function accountId(context: RouteContext): Promise<string> {
  const { id } = await context.params;
  const parsed = IdSchema.safeParse(id);
  if (!parsed.success) throw new ApiError(404, "Cuenta no encontrada");
  return parsed.data;
}

async function readObject(request: Request): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError(400, "El cuerpo debe ser JSON válido");
  }
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await accountId(context);
    const body = await readObject(request);
    const input = parseValue({ ...body, id }, UpdateAccountInputSchema);

    const { result } = await withUserContext(getDb(), user.id, (tx) => updateAccount(tx, user.id, input));
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

// Archivar es un soft delete. La clave de idempotencia va en el cuerpo.
export async function DELETE(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const id = await accountId(context);
    const body = parseValue({ ...(await readObject(request)), id }, ArchiveAccountInputSchema);
    const { result } = await withUserContext(getDb(), user.id, (tx) =>
      archiveAccount(tx, user.id, id, body.idempotencyKey),
    );
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

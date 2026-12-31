import { getDb } from "@lino/db";
import { handleRevocationRequest } from "@/server/oauth/tokens";
import { preflightResponse } from "@/server/oauth/http";

// Revocación de tokens (RFC 7009).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleRevocationRequest(getDb(), request);
}

export function OPTIONS() {
  return preflightResponse();
}

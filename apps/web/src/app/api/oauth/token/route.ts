import { getDb } from "@lino/db";
import { handleTokenRequest } from "@/server/oauth/tokens";
import { preflightResponse } from "@/server/oauth/http";

// Token endpoint de OAuth 2.1: authorization_code (con PKCE) y refresh_token (con rotación).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleTokenRequest(getDb(), request);
}

export function OPTIONS() {
  return preflightResponse();
}

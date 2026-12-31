import { authorizationServerMetadata, publicOrigin } from "@/server/oauth/config";
import { oauthJson, preflightResponse } from "@/server/oauth/http";

// Mismo documento que RFC 8414. Algunos clientes solo buscan openid-configuration.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const origin = publicOrigin(request.headers, request.url);
  return oauthJson(200, authorizationServerMetadata(origin), { "Cache-Control": "public, max-age=300" });
}

export function OPTIONS() {
  return preflightResponse();
}

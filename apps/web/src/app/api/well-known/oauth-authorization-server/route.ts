import { authorizationServerMetadata, publicOrigin } from "@/server/oauth/config";
import { oauthJson, preflightResponse } from "@/server/oauth/http";

// RFC 8414. Next reescribe /.well-known/oauth-authorization-server a esta ruta.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const origin = publicOrigin(request.headers, request.url);
  return oauthJson(200, authorizationServerMetadata(origin), { "Cache-Control": "public, max-age=300" });
}

export function OPTIONS() {
  return preflightResponse();
}

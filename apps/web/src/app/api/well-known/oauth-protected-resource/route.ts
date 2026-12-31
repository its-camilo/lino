import { oauthJson, preflightResponse } from "@/server/oauth/http";
import { protectedResourceMetadata, publicOrigin } from "@/server/oauth/config";

// RFC 9728. Next reescribe /.well-known/oauth-protected-resource[/api/mcp] a esta ruta.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const origin = publicOrigin(request.headers, request.url);
  return oauthJson(200, protectedResourceMetadata(origin), { "Cache-Control": "public, max-age=300" });
}

export function OPTIONS() {
  return preflightResponse();
}

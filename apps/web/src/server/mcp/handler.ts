import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "@lino/contracts";
import type { ModuleEnv } from "@lino/core";
import type { Db } from "@lino/db";
import { authenticateMcpToken, type McpPrincipal } from "../mcp-tokens";
import { ACCESS_TOKEN_PREFIX, publicOrigin } from "../oauth/config";
import { authenticateOAuthAccessToken } from "../oauth/tokens";
import { readBearerToken } from "./bearer";
import { enabledMcpTools } from "./registry";
import { hasScope } from "./scopes";
import { buildMcpServer } from "./server";

export interface McpHandlerOptions {
  db: Db;
  // Variables de entorno para los flags MODULE_<ID>. La ruta pasa process.env.
  env: ModuleEnv;
}

// Llamada a herramienta dentro de un mensaje JSON-RPC. Lo que no encaja se ignora.
const ToolCallMessage = z.object({
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.literal("tools/call"),
  params: z.object({ name: z.string() }),
});

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function jsonRpcError(
  status: number,
  id: string | number | null,
  code: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse(status, { jsonrpc: "2.0", error: { code, message }, id }, headers);
}

// Token OAuth (lino_at_) o token personal (lino_). Si un token personal casualmente empieza igual,
// el intento OAuth no lo encuentra y se prueba el token personal.
async function authenticateBearer(db: Db, rawToken: string): Promise<McpPrincipal | null> {
  if (rawToken.startsWith(ACCESS_TOKEN_PREFIX)) {
    const oauth = await authenticateOAuthAccessToken(db, rawToken);
    if (oauth) return oauth;
  }
  return authenticateMcpToken(db, rawToken);
}

// POST /api/mcp. Autentica el Bearer (OAuth o personal), exige scope para escrituras y delega en el
// transporte Streamable HTTP en modo sin estado (una instancia de servidor por petición).
export async function handleMcpPost(request: Request, options: McpHandlerOptions): Promise<Response> {
  try {
    const origin = publicOrigin(request.headers, request.url);
    const rawToken = readBearerToken(request.headers.get("authorization"));
    const principal = rawToken ? await authenticateBearer(options.db, rawToken) : null;
    if (!principal) {
      return jsonResponse(
        401,
        { jsonrpc: "2.0", error: { code: -32001, message: "Token MCP ausente o inválido" }, id: null },
        { "WWW-Authenticate": `Bearer realm="lino-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonRpcError(400, null, -32700, "Parse error");
    }

    const tools = enabledMcpTools(options.env);
    const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));

    for (const message of Array.isArray(body) ? body : [body]) {
      const call = ToolCallMessage.safeParse(message);
      if (!call.success) continue;
      const tool = toolsByName.get(call.data.params.name);
      if (tool?.scope === "lino:write" && !hasScope(principal.scopes, "lino:write")) {
        return jsonRpcError(403, call.data.id ?? null, -32003, "El token no tiene el scope lino:write", {
          "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="lino:write"',
        });
      }
    }

    const server = buildMcpServer({
      db: options.db,
      caller: { userId: principal.userId, tokenId: principal.tokenId, label: principal.label, scopes: principal.scopes },
      tools,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return await transport.handleRequest(request, { parsedBody: body });
  } catch (error) {
    console.error("Error no controlado en /api/mcp:", error instanceof Error ? error.message : "desconocido");
    return jsonRpcError(500, null, -32603, "Error interno del servidor");
  }
}

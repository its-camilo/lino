import { getDb } from "@lino/db";
import { handleMcpPost } from "@/server/mcp/handler";

// Servidor MCP de Lino (Streamable HTTP, respuestas JSON). Autenticación: Bearer de Perfil → Integraciones.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

export async function POST(request: Request) {
  return handleMcpPost(request, { db: getDb(), env: process.env });
}

export function GET() {
  return methodNotAllowed();
}

export function DELETE() {
  return methodNotAllowed();
}

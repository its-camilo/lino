import { getDb } from "@lino/db";
import { handleRegisterRequest } from "@/server/oauth/clients";
import { oauthError, preflightResponse } from "@/server/oauth/http";

// Registro dinámico de clientes (RFC 7591). Sin sesión: cualquier cliente puede registrarse.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    return await handleRegisterRequest(getDb(), request);
  } catch (error) {
    console.error("Error no controlado en el registro OAuth:", error instanceof Error ? error.message : "desconocido");
    return oauthError(500, "server_error", "Error interno del servidor.");
  }
}

export function OPTIONS() {
  return preflightResponse();
}

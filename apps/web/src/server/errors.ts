import { NextResponse } from "next/server";
import { FxRateNotFoundError } from "@lino/core";

// Error esperado de la API. El mensaje va en español y puede ir al usuario.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues?: string[],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ error: "No autenticado" }, { status: 401 });
}

// Convierte cualquier error en respuesta JSON. Los errores inesperados no revelan detalles.
export function errorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return NextResponse.json({ error: error.message, issues: error.issues ?? [] }, { status: error.status });
  }
  if (error instanceof FxRateNotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 422 });
  }

  // Códigos de Postgres: 23514 viene de los triggers del esquema (p. ej. ciclos), 23505 de unicidad.
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "23514") {
    return NextResponse.json({ error: errorMessage(error) }, { status: 422 });
  }
  if (code === "23505") {
    return NextResponse.json({ error: "Ya existe un registro igual" }, { status: 409 });
  }

  console.error("Error no controlado en la API:", errorMessage(error));
  return NextResponse.json({ error: "Error interno" }, { status: 500 });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Error desconocido";
}

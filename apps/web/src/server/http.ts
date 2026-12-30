import { ApiError } from "./errors";

// Esquema mínimo compatible con los de Zod. Evita importar zod en la app.
export interface RequestSchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: { issues: ReadonlyArray<{ message: string; path: ReadonlyArray<PropertyKey> }> } };
}

// Lee y valida el cuerpo JSON en la frontera. Lanza ApiError 400 si no es válido.
export async function parseBody<T>(request: Request, schema: RequestSchema<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError(400, "El cuerpo debe ser JSON válido");
  }
  return parseValue(raw, schema);
}

export function parseValue<T>(raw: unknown, schema: RequestSchema<T>): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const field = issue.path.map(String).join(".");
      return field ? `${field}: ${issue.message}` : issue.message;
    });
    throw new ApiError(400, "Datos inválidos", issues);
  }
  return result.data;
}

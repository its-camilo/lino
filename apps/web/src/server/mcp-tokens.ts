import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { CreateMcpTokenInput, McpScope, McpTokenDto } from "@lino/contracts";
import { type Db, type DbTransaction, mcpTokens } from "@lino/db";
import { ApiError } from "./errors";
import { normalizeScopes } from "./mcp/scopes";

type McpTokenRow = typeof mcpTokens.$inferSelect;

const TOKEN_PREFIX = "lino_";
const SCOPE_VALUES: readonly McpScope[] = ["lino:read", "lino:write"];

// Quién llama a /api/mcp. tokenId es null con OAuth: la etiqueta es el nombre del cliente.
export interface McpPrincipal {
  tokenId: string | null;
  userId: string;
  label: string;
  scopes: McpScope[];
}

// Token plano: "lino_" más 24 bytes aleatorios en base64url. Solo se muestra una vez.
export function generateMcpToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
}

// Prefijo visible en la UI para reconocer el token sin revelarlo.
export function mcpTokenPrefix(token: string): string {
  return token.slice(0, 12);
}

// En la base solo se guarda el hash SHA-256 del token.
export function hashMcpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toMcpTokenDto(row: McpTokenRow): McpTokenDto {
  return {
    id: row.id,
    label: row.label,
    tokenPrefix: row.tokenPrefix,
    scopes: row.scopes.filter(isScope),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function isScope(value: string): value is McpScope {
  return (SCOPE_VALUES as readonly string[]).includes(value);
}

// Crea un token y devuelve el valor plano una sola vez junto con su registro.
export async function createMcpToken(
  tx: DbTransaction,
  userId: string,
  input: CreateMcpTokenInput,
): Promise<{ token: string; mcpToken: McpTokenDto }> {
  const token = generateMcpToken();
  const [row] = await tx
    .insert(mcpTokens)
    .values({
      userId,
      label: input.label,
      tokenPrefix: mcpTokenPrefix(token),
      tokenHash: hashMcpToken(token),
      scopes: normalizeScopes(input.scopes),
    })
    .returning();
  if (!row) throw new Error("La inserción del token no devolvió filas");
  return { token, mcpToken: toMcpTokenDto(row) };
}

export async function listMcpTokens(tx: DbTransaction): Promise<McpTokenDto[]> {
  const rows = await tx.select().from(mcpTokens).orderBy(desc(mcpTokens.createdAt));
  return rows.map(toMcpTokenDto);
}

// Revoca un token. Revocar dos veces devuelve el mismo registro sin error.
export async function revokeMcpToken(tx: DbTransaction, userId: string, tokenId: string): Promise<McpTokenDto> {
  const owned = and(eq(mcpTokens.id, tokenId), eq(mcpTokens.userId, userId));
  const [revoked] = await tx
    .update(mcpTokens)
    .set({ revokedAt: new Date() })
    .where(and(owned, isNull(mcpTokens.revokedAt)))
    .returning();
  if (revoked) return toMcpTokenDto(revoked);

  const [existing] = await tx.select().from(mcpTokens).where(owned).limit(1);
  if (!existing) throw new ApiError(404, "Token no encontrado");
  return toMcpTokenDto(existing);
}

// Busca el token por hash. La función SQL salta RLS porque aún no hay usuario en la sesión.
// Devuelve null si el token no existe o está revocado.
export async function authenticateMcpToken(db: Db, rawToken: string): Promise<McpPrincipal | null> {
  if (!rawToken.startsWith(TOKEN_PREFIX)) return null;

  const result = await db.execute<{ id: string; user_id: string; label: string; scopes: string[] }>(
    sql`SELECT id, user_id, label, scopes FROM resolve_mcp_token(${hashMcpToken(rawToken)})`,
  );
  const row = result.rows[0];
  if (!row) return null;

  return {
    tokenId: row.id,
    userId: row.user_id,
    label: row.label,
    scopes: row.scopes.filter(isScope),
  };
}

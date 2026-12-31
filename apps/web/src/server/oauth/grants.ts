import { and, desc, eq, isNull } from "drizzle-orm";
import type { OAuthGrantDto } from "@lino/contracts";
import { type DbTransaction, oauthClients, oauthGrants, oauthTokens } from "@lino/db";
import { ApiError } from "../errors";
import { isMcpScope } from "./config";

type GrantRow = {
  id: string;
  clientName: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

function toGrantDto(row: GrantRow): OAuthGrantDto {
  return {
    id: row.id,
    clientName: row.clientName,
    scopes: row.scopes.filter(isMcpScope),
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

const grantColumns = {
  id: oauthGrants.id,
  clientName: oauthClients.clientName,
  scopes: oauthGrants.scopes,
  createdAt: oauthGrants.createdAt,
  lastUsedAt: oauthGrants.lastUsedAt,
  revokedAt: oauthGrants.revokedAt,
};

// Aplicaciones conectadas del usuario. El filtro por userId va además de RLS: no depende solo de la conexión.
export async function listOAuthGrants(tx: DbTransaction, userId: string): Promise<OAuthGrantDto[]> {
  const rows = await tx
    .select(grantColumns)
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthGrants.clientId))
    .where(eq(oauthGrants.userId, userId))
    .orderBy(desc(oauthGrants.createdAt));
  return rows.map(toGrantDto);
}

// Revoca el grant y todos sus tokens. Revocar dos veces no falla. Un grant ajeno o inexistente da 404.
export async function revokeOAuthGrant(tx: DbTransaction, userId: string, grantId: string): Promise<OAuthGrantDto> {
  const owned = and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId));
  const [existing] = await tx
    .select(grantColumns)
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthGrants.clientId))
    .where(owned)
    .limit(1);
  if (!existing) throw new ApiError(404, "Aplicación no encontrada");

  const now = new Date();
  await tx
    .update(oauthTokens)
    .set({ revokedAt: now })
    .where(and(eq(oauthTokens.grantId, grantId), eq(oauthTokens.userId, userId), isNull(oauthTokens.revokedAt)));
  await tx
    .update(oauthGrants)
    .set({ revokedAt: now })
    .where(and(owned, isNull(oauthGrants.revokedAt)));

  const [updated] = await tx
    .select(grantColumns)
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthGrants.clientId))
    .where(owned)
    .limit(1);
  if (!updated) throw new Error("La aplicación revocada no se pudo volver a leer");
  return toGrantDto(updated);
}

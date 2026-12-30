import { eq } from "drizzle-orm";
import type { NativeCurrency, Theme, UpdateUserSettingsInput, UserSettings } from "@lino/contracts";
import { type DbTransaction, userSettings } from "@lino/db";
import { idempotentWrite } from "./audit";

type SettingsRow = typeof userSettings.$inferSelect;

// Datos del usuario que sirven de valor inicial si la fila de ajustes no existe.
export interface SettingsSeed {
  name: string;
  image: string | null;
}

function toSettingsDto(row: SettingsRow): UserSettings {
  return {
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    nativeCurrency: row.nativeCurrency as NativeCurrency,
    theme: row.theme as Theme,
    hideBalances: row.hideBalances,
    aiConfirmWrites: row.aiConfirmWrites,
  };
}

// El hook de alta crea esta fila. Este respaldo cubre usuarios creados antes del hook.
async function ensureRow(tx: DbTransaction, userId: string, seed: SettingsSeed): Promise<SettingsRow> {
  const [existing] = await tx.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  if (existing) return existing;

  await tx
    .insert(userSettings)
    .values({ userId, displayName: seed.name, avatarUrl: seed.image, nativeCurrency: "COP", theme: "claro" })
    .onConflictDoNothing();

  const [row] = await tx.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  if (!row) throw new Error("No se pudo crear la fila de ajustes");
  return row;
}

export async function getSettings(tx: DbTransaction, userId: string, seed: SettingsSeed): Promise<UserSettings> {
  return toSettingsDto(await ensureRow(tx, userId, seed));
}

export function updateSettings(tx: DbTransaction, userId: string, seed: SettingsSeed, input: UpdateUserSettingsInput) {
  return idempotentWrite(
    tx,
    { userId, toolName: "settings.update", entityType: "user_settings", idempotencyKey: input.idempotencyKey },
    async () => {
      const current = await ensureRow(tx, userId, seed);

      const set: Partial<typeof userSettings.$inferInsert> = { updatedAt: new Date() };
      if (input.displayName !== undefined) set.displayName = input.displayName;
      if (input.avatarUrl !== undefined) set.avatarUrl = input.avatarUrl;
      if (input.nativeCurrency !== undefined) set.nativeCurrency = input.nativeCurrency;
      if (input.theme !== undefined) set.theme = input.theme;
      if (input.hideBalances !== undefined) set.hideBalances = input.hideBalances;
      if (input.aiConfirmWrites !== undefined) set.aiConfirmWrites = input.aiConfirmWrites;

      await tx.update(userSettings).set(set).where(eq(userSettings.userId, userId));
      const after = await ensureRow(tx, userId, seed);

      return { result: toSettingsDto(after), entityId: userId, before: toSettingsDto(current) };
    },
  );
}

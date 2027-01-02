import { eq } from "drizzle-orm";
import {
  type NativeCurrency,
  NativeCurrencySchema,
  type Theme,
  type UpdateUserSettingsInput,
  type UserSettings,
} from "@lino/contracts";
import { type DbTransaction, userSettings } from "@lino/db";
import { type AuditActor, idempotentWrite } from "./audit";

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
    riskFreeRateEa: row.riskFreeRateEa,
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

// Moneda nativa para las herramientas MCP, que no reciben datos de sesión. Sin fila, COP.
export async function getNativeCurrency(tx: DbTransaction, userId: string): Promise<NativeCurrency> {
  const [row] = await tx
    .select({ nativeCurrency: userSettings.nativeCurrency })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return NativeCurrencySchema.parse(row?.nativeCurrency ?? "COP");
}

// Si las escrituras del asistente y del MCP piden confirmación. Sin fila, vale el valor por defecto: sí.
export async function readAiConfirmWrites(tx: DbTransaction, userId: string): Promise<boolean> {
  const [row] = await tx
    .select({ aiConfirmWrites: userSettings.aiConfirmWrites })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row?.aiConfirmWrites ?? true;
}

export function updateSettings(
  tx: DbTransaction,
  userId: string,
  seed: SettingsSeed,
  input: UpdateUserSettingsInput,
  actor?: AuditActor,
) {
  return idempotentWrite(
    tx,
    { ...actor, userId, toolName: "settings.update", entityType: "user_settings", idempotencyKey: input.idempotencyKey },
    async () => {
      const current = await ensureRow(tx, userId, seed);

      const set: Partial<typeof userSettings.$inferInsert> = { updatedAt: new Date() };
      if (input.displayName !== undefined) set.displayName = input.displayName;
      if (input.avatarUrl !== undefined) set.avatarUrl = input.avatarUrl;
      if (input.nativeCurrency !== undefined) set.nativeCurrency = input.nativeCurrency;
      if (input.theme !== undefined) set.theme = input.theme;
      if (input.hideBalances !== undefined) set.hideBalances = input.hideBalances;
      if (input.aiConfirmWrites !== undefined) set.aiConfirmWrites = input.aiConfirmWrites;
      if (input.riskFreeRateEa !== undefined) set.riskFreeRateEa = input.riskFreeRateEa;

      await tx.update(userSettings).set(set).where(eq(userSettings.userId, userId));
      const after = await ensureRow(tx, userId, seed);

      return { result: toSettingsDto(after), entityId: userId, before: toSettingsDto(current) };
    },
  );
}

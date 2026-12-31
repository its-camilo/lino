import { type ModuleEnv, isModuleEnabled } from "@lino/core";
import type { Db } from "@lino/db";
import { syncForNightly } from "../integrations/service";
import { listUserIds, snapshotUser } from "../snapshots";
import type { IntegrationProvider } from "@lino/contracts";

const PROVIDERS: readonly IntegrationProvider[] = ["binance", "ibkr"];

export interface NightlyDeps {
  listUsers?: (db: Db) => Promise<string[]>;
  syncUser?: (db: Db, userId: string, provider: IntegrationProvider, today: string) => Promise<unknown>;
  snapshot?: (db: Db, userId: string, today: string) => Promise<void>;
}

export interface NightlyResult {
  ok: boolean;
  date: string;
  users: number;
  failed: number;
  integrationFailures: number;
}

// Job de las 23:00 (Bogotá). Primero sincroniza Binance e IBKR de todos los usuarios con credenciales
// (si MODULE_INTEGRACIONES está activo) y después escribe los snapshots. Un usuario que falla no
// detiene a los demás. Los fallos de sincronización quedan en last_error; los de snapshot dan ok=false.
export async function runNightlyJob(db: Db, env: ModuleEnv, today: string, deps: NightlyDeps = {}): Promise<NightlyResult> {
  const listUsers = deps.listUsers ?? listUserIds;
  const syncUser = deps.syncUser ?? syncForNightly;
  const snapshot = deps.snapshot ?? snapshotUser;

  const userIds = await listUsers(db);

  let integrationFailures = 0;
  if (isModuleEnabled("integraciones", env)) {
    for (const userId of userIds) {
      for (const provider of PROVIDERS) {
        try {
          const outcome = await syncUser(db, userId, provider, today);
          if (outcome === "failed") integrationFailures += 1;
        } catch {
          // syncForNightly no lanza; esta rama solo cubre dependencias inyectadas que fallen.
          integrationFailures += 1;
        }
      }
    }
  }

  let failed = 0;
  for (const userId of userIds) {
    try {
      await snapshot(db, userId, today);
    } catch (error) {
      failed += 1;
      console.error("Snapshot fallido para un usuario:", error instanceof Error ? error.message : "error");
    }
  }

  return { ok: failed === 0, date: today, users: userIds.length, failed, integrationFailures };
}

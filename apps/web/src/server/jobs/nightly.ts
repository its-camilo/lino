import { type ModuleEnv, isModuleEnabled } from "@lino/core";
import { type Db, withUserContext } from "@lino/db";
import { runAccrualJob } from "../accrual";
import { syncForNightly } from "../integrations/service";
import { refreshTaxPendings } from "../renta";
import { listUserIds, snapshotUser } from "../snapshots";
import type { IntegrationProvider } from "@lino/contracts";

const PROVIDERS: readonly IntegrationProvider[] = ["binance", "ibkr"];

export interface NightlyDeps {
  listUsers?: (db: Db) => Promise<string[]>;
  syncUser?: (db: Db, userId: string, provider: IntegrationProvider, today: string) => Promise<unknown>;
  snapshot?: (db: Db, userId: string, today: string) => Promise<void>;
  syncRenta?: (db: Db, userId: string, today: string) => Promise<void>;
  accrue?: (db: Db, userIds: string[], today: string) => Promise<{ failed: number }>;
}

export interface NightlyResult {
  ok: boolean;
  date: string;
  users: number;
  failed: number;
  integrationFailures: number;
  accrualFailures: number;
}

// Job de las 23:00 (Bogotá). Primero acumula los rendimientos de cajitas y CDT, así una caída de Binance o IBKR
// no los impide. Después sincroniza Binance e IBKR de todos los usuarios con credenciales (si MODULE_INTEGRACIONES
// está activo) y por último escribe los snapshots, que ya incluyen esos rendimientos. Un usuario que falla no
// detiene a los demás. Los fallos de sincronización quedan en last_error; los de rendimientos y de snapshot dan ok=false.
export async function runNightlyJob(db: Db, env: ModuleEnv, today: string, deps: NightlyDeps = {}): Promise<NightlyResult> {
  const listUsers = deps.listUsers ?? listUserIds;
  const syncUser = deps.syncUser ?? syncForNightly;
  const accrue = deps.accrue ?? runAccrualJob;
  const snapshot = deps.snapshot ?? snapshotUser;
  const syncRenta = deps.syncRenta ?? refreshRentaPendings;

  const userIds = await listUsers(db);

  // Rendimientos antes de las integraciones y de los snapshots. Una excepción inesperada no impide los snapshots.
  let accrualFailures = 0;
  try {
    accrualFailures = (await accrue(db, userIds, today)).failed;
  } catch (error) {
    accrualFailures = 1;
    console.error("Job de rendimientos fallido:", error instanceof Error ? error.message : "error");
  }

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

  // Pendientes de Renta del año en curso, con MODULE_RENTA activo. Un fallo no cuenta como fallo del snapshot.
  if (isModuleEnabled("renta", env)) {
    for (const userId of userIds) {
      try {
        await syncRenta(db, userId, today);
      } catch (error) {
        console.error("Pendientes de Renta fallidos para un usuario:", error instanceof Error ? error.message : "error");
      }
    }
  }

  return {
    ok: failed === 0 && accrualFailures === 0,
    date: today,
    users: userIds.length,
    failed,
    integrationFailures,
    accrualFailures,
  };
}

// Sincroniza los pendientes de Renta del año de `today`, leyendo el estado actual de cada usuario.
async function refreshRentaPendings(db: Db, userId: string, today: string): Promise<void> {
  await withUserContext(db, userId, (tx) => refreshTaxPendings(tx, userId, Number(today.slice(0, 4)), new Date().toISOString()));
}

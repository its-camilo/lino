import { eq } from "drizzle-orm";
import type { RiskFreeRateDto } from "@lino/contracts";
import {
  dec,
  mul,
  overnightAverageRate,
  type OvernightAverage,
  SUPERFINANCIERA_FILTER,
  SUPERFINANCIERA_SOURCE,
  toFixed,
} from "@lino/core";
import { type DbTransaction, userSettings } from "@lino/db";

// Tasa libre de riesgo de Sharpe y Sortino. Orden: valor manual del usuario, luego la automática
// (solo COP, de la Superintendencia Financiera) y si no hay ninguna, no se inventa una cifra.
// La fuente es datos.gov.co, conjunto axk9-g2nh (ver SUPERFINANCIERA_SOURCE en core).

const DATASET_URL = "https://www.datos.gov.co/resource/axk9-g2nh.json";
const FETCH_TIMEOUT_MS = 5_000;
// La tasa cambia a diario. Una lectura buena sirve varias horas; un fallo se reintenta en diez minutos.
const CACHE_OK_MS = 6 * 3_600_000;
const CACHE_FAILED_MS = 10 * 60_000;
const UNAVAILABLE_REASON =
  "No se pudo leer la tasa automática de la Superintendencia Financiera. Configúrala en Perfil → Ajustes.";

export type AutomaticRiskFree = { ok: true; average: OvernightAverage } | { ok: false; reason: string };

export interface RiskFreeResolution {
  dto: RiskFreeRateDto;
  // Tasa E.A. como fracción con 6 decimales, o null si no hay tasa. Con null, Sharpe y Sortino no aplican.
  annualFraction: string | null;
}

// Consulta de Socrata: interbancarios activos (uca 4) overnight en pesos (subcuenta 20), del más reciente al más antiguo.
export function superfinancieraUrl(): string {
  const url = new URL(DATASET_URL);
  url.searchParams.set("$select", "fechacorte,tasa,monto");
  url.searchParams.set("$where", `uca='${SUPERFINANCIERA_FILTER.uca}' AND subcuenta='${SUPERFINANCIERA_FILTER.subcuenta}'`);
  url.searchParams.set("$order", "fechacorte DESC");
  url.searchParams.set("$limit", "2000");
  return url.toString();
}

let cache: { expiresAt: number; value: AutomaticRiskFree } | null = null;

// Tasa automática con caché en memoria y timeout corto. Nunca lanza: un fallo se vuelve una razón.
export async function loadAutomaticRiskFree(today: string, now: number = Date.now()): Promise<AutomaticRiskFree> {
  if (cache && cache.expiresAt > now) return cache.value;

  let value: AutomaticRiskFree;
  let ttl = CACHE_FAILED_MS;
  try {
    const response = await fetch(superfinancieraUrl(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`datos.gov.co respondió ${response.status}`);

    const raw: unknown = await response.json();
    const average = Array.isArray(raw) ? overnightAverageRate(raw, today) : null;
    if (average) {
      value = { ok: true, average };
      ttl = CACHE_OK_MS;
    } else {
      value = { ok: false, reason: UNAVAILABLE_REASON };
    }
  } catch {
    value = { ok: false, reason: UNAVAILABLE_REASON };
  }

  cache = { expiresAt: now + ttl, value };
  return value;
}

// Tasa que usa el análisis del usuario. Lee su valor manual en user_settings (filtrado por userId además de RLS).
export async function resolveRiskFree(
  tx: DbTransaction,
  userId: string,
  nativeCurrency: string,
  today: string,
): Promise<RiskFreeResolution> {
  const [row] = await tx
    .select({ riskFreeRateEa: userSettings.riskFreeRateEa })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);

  const manual = row?.riskFreeRateEa ?? null;
  if (manual !== null) {
    return {
      dto: {
        origin: "manual",
        annualPct: toFixed(mul(dec(manual), dec("100")), 4),
        asOf: null,
        source: "Valor manual en Perfil → Ajustes",
        reason: null,
      },
      annualFraction: manual,
    };
  }

  if (nativeCurrency !== "COP") {
    return {
      dto: {
        origin: "none",
        annualPct: null,
        asOf: null,
        source: null,
        reason: `No hay una tasa libre de riesgo verificada para ${nativeCurrency}. Configúrala en Perfil → Ajustes.`,
      },
      annualFraction: null,
    };
  }

  const automatic = await loadAutomaticRiskFree(today);
  if (!automatic.ok) {
    return {
      dto: { origin: "none", annualPct: null, asOf: null, source: null, reason: automatic.reason },
      annualFraction: null,
    };
  }

  const { average } = automatic;
  return {
    dto: {
      origin: "superfinanciera",
      annualPct: toFixed(mul(dec(average.annualFraction), dec("100")), 4),
      asOf: average.date,
      source: SUPERFINANCIERA_SOURCE,
      reason: null,
    },
    annualFraction: average.annualFraction,
  };
}

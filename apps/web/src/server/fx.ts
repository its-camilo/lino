import { and, desc, eq, lte, sql } from "drizzle-orm";
import { CurrencyCodeSchema } from "@lino/contracts";
import { type FxRateLookup, parseDatosGovTrm } from "@lino/core";
import { type Db, type DbTransaction, fxRates } from "@lino/db";

export const TRM_URL = "https://www.datos.gov.co/resource/ceyp-9c7c.json?$limit=30&$order=vigenciadesde%20DESC";

// Última tasa disponible de cada par con fecha <= asOf. Así una tasa de ayer
// sirve hoy hasta que llegue una nueva (fill-forward).
export async function loadFxRates(tx: DbTransaction, asOf: string): Promise<FxRateLookup[]> {
  const rows = await tx
    .selectDistinctOn([fxRates.baseCurrency, fxRates.quoteCurrency], {
      baseCurrency: fxRates.baseCurrency,
      quoteCurrency: fxRates.quoteCurrency,
      rate: fxRates.rate,
    })
    .from(fxRates)
    .where(lte(fxRates.date, asOf))
    .orderBy(fxRates.baseCurrency, fxRates.quoteCurrency, desc(fxRates.date));

  return rows.map((row) => ({
    baseCurrency: CurrencyCodeSchema.parse(row.baseCurrency),
    quoteCurrency: CurrencyCodeSchema.parse(row.quoteCurrency),
    rate: row.rate,
  }));
}

export async function latestUsdCopRate(
  tx: DbTransaction,
  asOf: string,
): Promise<{ date: string; rate: string; source: string } | null> {
  const [row] = await tx
    .select({ date: fxRates.date, rate: fxRates.rate, source: fxRates.source })
    .from(fxRates)
    .where(and(eq(fxRates.baseCurrency, "USD"), eq(fxRates.quoteCurrency, "COP"), lte(fxRates.date, asOf)))
    .orderBy(desc(fxRates.date))
    .limit(1);
  return row ?? null;
}

// Descarga la TRM oficial y la guarda. Fuente global, sin RLS.
export async function syncTrm(db: Db): Promise<{ stored: number }> {
  const response = await fetch(TRM_URL, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`datos.gov.co respondió ${response.status}`);

  const raw: unknown = await response.json();
  if (!Array.isArray(raw)) throw new Error("La respuesta de datos.gov.co no es una lista");

  // Socrata puede mandar `valor` como número. El parser espera texto decimal.
  const rows = parseDatosGovTrm(raw.map(normalizeTrmRow));
  if (rows.length === 0) return { stored: 0 };

  await db
    .insert(fxRates)
    .values(rows.map((row) => ({ ...row })))
    .onConflictDoUpdate({
      target: [fxRates.date, fxRates.baseCurrency, fxRates.quoteCurrency],
      set: { rate: sql`excluded.rate`, source: sql`excluded.source` },
    });

  return { stored: rows.length };
}

function normalizeTrmRow(row: unknown): unknown {
  if (typeof row !== "object" || row === null) return row;
  const valor = (row as { valor?: unknown }).valor;
  return typeof valor === "number" ? { ...row, valor: String(valor) } : row;
}

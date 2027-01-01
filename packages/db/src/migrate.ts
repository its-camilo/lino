import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { createPool } from "./client";

const MIGRATIONS_DIR = fileURLToPath(new URL("../drizzle/", import.meta.url));

// Clave fija del candado de asesoría. Evita que dos ejecuciones migren a la vez.
const MIGRATION_LOCK_KEY = 7243001;

export interface MigrationResult {
  applied: string[];
}

// Aplica en orden los .sql que aún no están en _lino_migrations.
// Todo corre en una sola transacción: si una migración falla, no queda nada a medias.
// Si un archivo ya aplicado cambió, se detiene: nunca reescribas una migración publicada.
export async function runMigrations(pool: Pool, dir: string = MIGRATIONS_DIR): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS _lino_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM _lino_migrations",
    );
    const appliedChecksums = new Map(rows.map((r) => [r.name, r.checksum]));

    const applied: string[] = [];
    for (const file of files) {
      const text = await readFile(path.join(dir, file), "utf8");
      const checksum = createHash("sha256").update(text).digest("hex");
      const known = appliedChecksums.get(file);

      if (known !== undefined) {
        if (known !== checksum) {
          throw new Error(`La migración ${file} cambió después de aplicarse. No la edites: crea una nueva.`);
        }
        continue;
      }

      await client.query(text);
      await client.query("INSERT INTO _lino_migrations (name, checksum) VALUES ($1, $2)", [file, checksum]);
      applied.push(file);
    }

    await client.query("COMMIT");
    return { applied };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Ejecución directa: `pnpm --filter @lino/db db:migrate`.
async function main(): Promise<void> {
  // Las migraciones usan el rol dueño si existe DATABASE_URL_MIGRATIONS. Si no, usan DATABASE_URL.
  const pool = createPool(process.env.DATABASE_URL_MIGRATIONS ?? process.env.DATABASE_URL);
  try {
    const { applied } = await runMigrations(pool);
    if (applied.length === 0) {
      console.log("Base de datos al día. No hay migraciones pendientes.");
    } else {
      console.log(`Migraciones aplicadas: ${applied.join(", ")}`);
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}

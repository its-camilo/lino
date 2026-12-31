import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Neon exige TLS. En CI y local, Postgres sin TLS. Si la URL trae sslmode, pg la respeta.
function sslFor(connectionString: string): PoolConfig["ssl"] {
  const url = new URL(connectionString);
  if (url.searchParams.has("sslmode")) return undefined;
  if (url.hostname.endsWith(".neon.tech")) return { rejectUnauthorized: true };
  return undefined;
}

// poolConfig permite ajustes puntuales, como un rol de sesión en las pruebas de RLS.
export function createPool(connectionString?: string, poolConfig: Partial<PoolConfig> = {}): Pool {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) throw new Error("Falta DATABASE_URL");

  const pool = new Pool({ connectionString: url, ssl: sslFor(url), max: 5, ...poolConfig });
  // Un error en una conexión ociosa no debe tumbar el proceso.
  pool.on("error", (err) => {
    console.error("Error en conexión ociosa de Postgres:", err.message);
  });
  return pool;
}

export function createDb(connectionString?: string, poolConfig: Partial<PoolConfig> = {}): Db {
  return drizzle(createPool(connectionString, poolConfig), { schema });
}

let instance: Db | undefined;

export function getDb(): Db {
  instance ??= createDb();
  return instance;
}

// Ejecuta fn en una transacción con el usuario fijado para RLS.
// set_config con is_local=true dura solo esta transacción, así que no se filtra
// al siguiente uso de la conexión del pool.
export function withUserContext<T>(db: Db, userId: string, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
  if (userId.trim().length === 0) throw new Error("withUserContext requiere un userId");

  return db.transaction(async (tx) => {
    await setUserContext(tx, userId);
    return fn(tx);
  });
}

// Fija el usuario de RLS dentro de una transacción ya abierta. Para flujos que
// necesitan una función previa a conocer al usuario y luego escribir en la misma transacción.
export async function setUserContext(tx: DbTransaction, userId: string): Promise<void> {
  if (userId.trim().length === 0) throw new Error("setUserContext requiere un userId");
  await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
}

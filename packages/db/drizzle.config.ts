import { defineConfig } from "drizzle-kit";

// Las migraciones son SQL escrito a mano en drizzle/0000_init.sql. Esta config sirve a
// drizzle-kit para herramientas (studio, introspección). No uses `generate` sin revisar.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});

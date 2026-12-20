import { defineConfig } from "drizzle-kit";

/**
 * Migration generation. After `drizzle-kit generate`, run
 * `bun src/server/db/embed-migrations.ts` so the executable carries the new SQL.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/server/db/schema.ts",
  out: "./src/server/db/migrations",
});

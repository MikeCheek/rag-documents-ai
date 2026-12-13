import { readFile } from "node:fs/promises";
import { config } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local" });
config();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set. Add it to .env.local (see .env.example).");
  process.exit(1);
}

const domains = ["extensions", "documents", "conversations", "agent", "operations", "daily"];
const finalize = ["indexes", "security", "defaults"];
const sql = postgres(databaseUrl, { prepare: false, onnotice: () => {} });
try {
  await sql.begin(async tx => {
    await tx`select pg_advisory_xact_lock(1827613473, 184926624)`;
    await tx`set local search_path = public, extensions`;
    const [existing] = await tx`
      select to_regclass('public.documents') is not null as initialized
    `;
    const names = [...domains, ...(existing.initialized ? ["legacy-columns"] : []), ...finalize];
    for (const name of names) {
      const body = await readFile(new URL(`../db/schema/${name}.sql`, import.meta.url), "utf8");
      try {
        await tx.unsafe(body);
      } catch (error) {
        throw new Error(`${name}.sql: ${error.message}`, { cause: error });
      }
    }
  });
  console.log("Database schema is ready.");
} catch (error) {
  console.error(`Database setup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}

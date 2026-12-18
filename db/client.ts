import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/**
 * One database type for every driver we use: Neon in production, an embedded
 * Postgres (PGlite) for local development and tests.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const MIGRATIONS_FOLDER = path.join(process.cwd(), "db", "migrations");

type GlobalWithDb = typeof globalThis & { __ideaguruDb?: Promise<Db> };
const globalWithDb = globalThis as GlobalWithDb;

async function connectNeon(url: string): Promise<Db> {
  const { Pool } = await import("@neondatabase/serverless");
  const { drizzle } = await import("drizzle-orm/neon-serverless");
  const pool = new Pool({ connectionString: url });
  return drizzle(pool, { schema }) as unknown as Db;
}

/** Embedded Postgres stored on local disk. Never used on Vercel. */
export async function connectLocal(dataDir: string | undefined): Promise<Db> {
  // The comments keep the bundler from pulling this dev-only database into the
  // production build; Node resolves it at runtime when it is actually needed.
  const { PGlite } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "@electric-sql/pglite");
  const { vector } = await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ "@electric-sql/pglite-pgvector"
  );
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  if (dataDir) await mkdir(path.dirname(dataDir), { recursive: true });
  const client = new PGlite({ dataDir, extensions: { vector } });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return db as unknown as Db;
}

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) return connectNeon(url);
  if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. Add the Neon database to this Vercel project.");
  }
  const dataDir = process.env.IDEAGURU_DATA_DIR ?? path.join(process.cwd(), ".data");
  return connectLocal(path.join(dataDir, "pglite"));
}

export function getDb(): Promise<Db> {
  if (!globalWithDb.__ideaguruDb) {
    globalWithDb.__ideaguruDb = connect().catch((error) => {
      globalWithDb.__ideaguruDb = undefined;
      throw error;
    });
  }
  return globalWithDb.__ideaguruDb;
}

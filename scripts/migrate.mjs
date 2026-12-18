// Applies pending database migrations to the Neon database.
// Runs before every Vercel build. Locally it does nothing when DATABASE_URL is
// not set. On Vercel it stops the build instead, so a site without a database
// or without sign-in can never be published.
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

if (process.env.VERCEL) {
  const required = { DATABASE_URL: url, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 0, CLERK_SECRET_KEY: 0 };
  const missing = Object.keys(required).filter((name) => !(required[name] || process.env[name]));
  if (missing.length > 0) {
    console.error(`[migrate] Not building: these settings are missing on Vercel: ${missing.join(", ")}.`);
    process.exit(1);
  }
}

if (!url) {
  console.log("[migrate] DATABASE_URL is not set, skipping migrations.");
  process.exit(0);
}

const pool = new Pool({ connectionString: url });
try {
  await migrate(drizzle(pool), { migrationsFolder: "./db/migrations" });
  console.log("[migrate] Database is up to date.");
} finally {
  await pool.end();
}

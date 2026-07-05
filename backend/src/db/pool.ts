import { Pool } from "pg";

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX ?? 20),
  idleTimeoutMillis: 30_000,
});

pool.on("error", (err) => {
  // A dropped idle connection should not crash the process.
  console.error("[pg pool] unexpected error on idle client", err);
});

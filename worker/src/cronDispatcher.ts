import cronParser from "cron-parser";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/**
 * Runs as a singleton process (or leader-elected via a distributed lock —
 * see docs/design-decisions.md) that ticks every 10s, finds due
 * scheduled_jobs rows, and materializes them into normal `jobs` rows so
 * every downstream system (execution history, DLQ, dashboard) treats a
 * cron firing exactly like any other job — no special-casing needed
 * elsewhere.
 */
async function tick() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Advisory lock ensures only one dispatcher instance runs this tick,
    // even if multiple are deployed for HA — the second one just skips.
    const lock = await client.query(`SELECT pg_try_advisory_xact_lock(hashtext('cron-dispatcher'))`);
    if (!lock.rows[0].pg_try_advisory_xact_lock) {
      await client.query("ROLLBACK");
      return;
    }

    const due = await client.query(
      `SELECT * FROM scheduled_jobs WHERE is_active AND next_run_at <= now() FOR UPDATE`
    );

    for (const row of due.rows) {
      await client.query(
        `INSERT INTO jobs (project_id, queue_id, job_type, payload, status)
         VALUES ($1, $2, $3, $4, 'queued')`,
        [row.project_id, row.queue_id, row.job_type, row.payload_template]
      );

      const next = cronParser.parseExpression(row.cron_expr, { tz: row.timezone }).next().toDate();
      await client.query(
        `UPDATE scheduled_jobs SET last_run_at = now(), next_run_at = $2 WHERE id = $1`,
        [row.id, next]
      );
    }

    await client.query("COMMIT");
    if (due.rows.length) console.log(`[cron] dispatched ${due.rows.length} job(s)`);
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[cron] tick failed", err);
  } finally {
    client.release();
  }
}

setInterval(tick, 10_000);
tick();

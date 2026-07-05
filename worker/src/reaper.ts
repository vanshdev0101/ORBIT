import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const STALE_WORKER_SECONDS = 30; // no heartbeat in this window => presumed dead
const STALE_JOB_SECONDS = 600; // running longer than this with a dead worker => reclaim

/**
 * Reliability safety net: if a worker process is killed (OOM, node crash,
 * host failure) while holding jobs in 'claimed'/'running', those jobs
 * would otherwise sit stuck forever since only the worker itself normally
 * transitions them onward. This reaper periodically:
 *   1. Marks workers offline if they've missed heartbeats.
 *   2. Finds jobs still marked running/claimed against an offline worker
 *      and requeues them (respecting max_attempts, same as any other
 *      failure) so no job is silently lost.
 */
async function reapTick() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `UPDATE workers SET status = 'offline'
       WHERE status != 'offline' AND last_seen_at < now() - ($1 || ' seconds')::interval`,
      [STALE_WORKER_SECONDS]
    );

    const orphaned = await client.query(
      `SELECT j.id, j.attempt, j.max_attempts
       FROM jobs j
       JOIN workers w ON w.id = j.claimed_by
       WHERE j.status IN ('claimed', 'running')
         AND w.status = 'offline'
         AND j.started_at < now() - ($1 || ' seconds')::interval`,
      [STALE_JOB_SECONDS]
    );

    for (const job of orphaned.rows) {
      if (job.attempt < job.max_attempts) {
        await client.query(
          `UPDATE jobs SET status = 'queued', claimed_by = NULL, claimed_at = NULL,
                  started_at = NULL, last_error = 'Reclaimed: worker went offline mid-execution'
           WHERE id = $1`,
          [job.id]
        );
      } else {
        await client.query(
          `UPDATE jobs SET status = 'dead_letter', last_error = 'Worker died, retries exhausted'
           WHERE id = $1`,
          [job.id]
        );
      }
    }

    await client.query("COMMIT");
    if (orphaned.rows.length) console.log(`[reaper] reclaimed ${orphaned.rows.length} orphaned job(s)`);
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[reaper] tick failed", err);
  } finally {
    client.release();
  }
}

setInterval(reapTick, 15_000);
reapTick();

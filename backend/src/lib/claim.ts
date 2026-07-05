import { PoolClient } from "pg";
import { pool } from "../db/pool";

export interface ClaimedJob {
  id: string;
  queue_id: string;
  job_type: string;
  payload: unknown;
  attempt: number;
  max_attempts: number;
  timeout_ms: number;
  retry_policy_id: string | null;
}

/**
 * Atomically claims up to `batchSize` runnable jobs for ONE queue on
 * behalf of `workerId`.
 *
 * Concurrency safety comes from two layers working together:
 *   1. `FOR UPDATE SKIP LOCKED` inside the CTE — if two workers race for
 *      the same rows, the loser simply skips locked rows instead of
 *      blocking or double-claiming them.
 *   2. The whole SELECT+UPDATE happens as a single statement (a CTE
 *      feeding an UPDATE...FROM), so there's no gap between "read" and
 *      "write" where another transaction could interleave.
 *
 * Queue concurrency_limit is enforced by first counting jobs already
 * in claimed/running for this queue, then only pulling up to the
 * remaining headroom. Two workers evaluating headroom concurrently is
 * safe: worst case both see stale headroom, but SKIP LOCKED still means
 * they can't grab the same row, so the limit is a soft cap that can be
 * exceeded by at most (number of workers - 1) jobs in a race — acceptable
 * for a concurrency *limit* used for backpressure rather than a hard quota.
 * For a hard quota, wrap this in `pg_advisory_xact_lock(hashtext(queue_id))`.
 */
export async function claimJobsForQueue(
  queueId: string,
  workerId: string,
  batchSize: number
): Promise<ClaimedJob[]> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");

    const queueRes = await client.query(
      `SELECT concurrency_limit, is_paused FROM queues WHERE id = $1`,
      [queueId]
    );
    if (queueRes.rowCount === 0 || queueRes.rows[0].is_paused) {
      await client.query("COMMIT");
      return [];
    }
    const { concurrency_limit } = queueRes.rows[0];

    const runningRes = await client.query(
      `SELECT count(*)::int AS n FROM jobs
       WHERE queue_id = $1 AND status IN ('claimed', 'running')`,
      [queueId]
    );
    const headroom = concurrency_limit - runningRes.rows[0].n;
    const limit = Math.max(0, Math.min(headroom, batchSize));

    if (limit === 0) {
      await client.query("COMMIT");
      return [];
    }

    const claimRes = await client.query(
      `WITH candidates AS (
         SELECT id FROM jobs
         WHERE queue_id = $1
           AND status IN ('queued', 'scheduled')
           AND scheduled_for <= now()
         ORDER BY priority DESC, scheduled_for ASC
         FOR UPDATE SKIP LOCKED
         LIMIT $2
       )
       UPDATE jobs
       SET status = 'claimed',
           claimed_by = $3,
           claimed_at = now(),
           attempt = jobs.attempt + 1
       FROM candidates
       WHERE jobs.id = candidates.id
       RETURNING jobs.id, jobs.queue_id, jobs.job_type, jobs.payload,
                 jobs.attempt, jobs.max_attempts, jobs.timeout_ms, jobs.retry_policy_id`,
      [queueId, limit, workerId]
    );

    await client.query("COMMIT");
    return claimRes.rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Marks a claimed job as running and opens its execution-history row. */
export async function markRunning(jobId: string, workerId: string, attempt: number) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE jobs SET status = 'running', started_at = now() WHERE id = $1`,
      [jobId]
    );
    const exec = await client.query(
      `INSERT INTO job_executions (job_id, attempt_number, worker_id, status)
       VALUES ($1, $2, $3, 'running') RETURNING id`,
      [jobId, attempt, workerId]
    );
    await client.query("COMMIT");
    return exec.rows[0].id as string;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

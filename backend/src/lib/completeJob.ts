import { pool } from "../db/pool";
import { computeBackoffMs, RetryPolicy, shouldRetry } from "./retryPolicy";

interface FinishOpts {
  jobId: string;
  executionId: string;
  attempt: number;
}

export async function completeJobSuccess(opts: FinishOpts, result: unknown) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE jobs SET status = 'completed', finished_at = now(), result = $2
       WHERE id = $1`,
      [opts.jobId, JSON.stringify(result ?? null)]
    );
    await client.query(
      `UPDATE job_executions
       SET status = 'completed', finished_at = now(),
           duration_ms = EXTRACT(EPOCH FROM (now() - started_at)) * 1000
       WHERE id = $1`,
      [opts.executionId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Handles a failed attempt: records the failure, then either schedules a
 * retry (status -> 'queued', scheduled_for pushed out by the backoff
 * strategy) or, once max_attempts is exhausted, promotes the job to the
 * Dead Letter Queue as a permanent failure. This function is the single
 * place lifecycle branches on "retry vs. give up", so it's the one place
 * to audit for correctness.
 */
export async function completeJobFailure(
  opts: FinishOpts,
  error: { message: string; stack?: string },
  policy: RetryPolicy | null
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `UPDATE job_executions
       SET status = 'failed', finished_at = now(),
           duration_ms = EXTRACT(EPOCH FROM (now() - started_at)) * 1000,
           error_message = $2, error_stack = $3
       WHERE id = $1`,
      [opts.executionId, error.message, error.stack ?? null]
    );

    const jobRow = await client.query(
      `SELECT project_id, queue_id, payload, max_attempts FROM jobs WHERE id = $1`,
      [opts.jobId]
    );
    const job = jobRow.rows[0];

    const effectivePolicy: RetryPolicy = policy ?? {
      strategy: "fixed",
      max_attempts: job.max_attempts,
      base_delay_ms: 5000,
      multiplier: 2,
      max_delay_ms: 3600000,
      jitter: true,
    };

    if (shouldRetry(effectivePolicy, opts.attempt)) {
      const delayMs = computeBackoffMs(effectivePolicy, opts.attempt);
      await client.query(
        `UPDATE jobs
         SET status = 'queued', last_error = $2,
             scheduled_for = now() + ($3 || ' milliseconds')::interval,
             claimed_by = NULL, claimed_at = NULL, started_at = NULL
         WHERE id = $1`,
        [opts.jobId, error.message, delayMs]
      );
    } else {
      await client.query(
        `UPDATE jobs SET status = 'dead_letter', finished_at = now(), last_error = $2
         WHERE id = $1`,
        [opts.jobId, error.message]
      );
      await client.query(
        `INSERT INTO dead_letter_jobs
           (job_id, project_id, queue_id, final_error, total_attempts, payload_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [opts.jobId, job.project_id, job.queue_id, error.message, opts.attempt, job.payload]
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Operator action from the dashboard: re-queue a job straight from the DLQ. */
export async function requeueFromDlq(dlqId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dlq = await client.query(`SELECT * FROM dead_letter_jobs WHERE id = $1`, [dlqId]);
    if (dlq.rowCount === 0) throw new Error("DLQ entry not found");
    const row = dlq.rows[0];

    await client.query(
      `UPDATE jobs SET status = 'queued', attempt = 0, scheduled_for = now(),
              claimed_by = NULL, claimed_at = NULL, started_at = NULL, finished_at = NULL
       WHERE id = $1`,
      [row.job_id]
    );
    await client.query(
      `UPDATE dead_letter_jobs SET reprocessed_at = now(), reprocessed_job_id = $1 WHERE id = $2`,
      [row.job_id, dlqId]
    );
    await client.query("COMMIT");
    return row.job_id as string;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

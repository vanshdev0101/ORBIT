import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool";
import { parsePagination, pageMeta } from "../lib/pagination";
import { ApiError } from "../middleware/errorHandler";

export const jobsRouter = Router();

const baseJobSchema = z.object({
  projectId: z.string().uuid(),
  queueId: z.string().uuid(),
  jobType: z.string().min(1),
  payload: z.record(z.any()).default({}),
  priority: z.number().int().default(0),
  maxAttempts: z.number().int().min(0).optional(),
  retryPolicyId: z.string().uuid().optional(),
  timeoutMs: z.number().int().positive().default(300000),
  idempotencyKey: z.string().optional(),
});

// Immediate + delayed jobs share one endpoint: "runAt" absent = immediate,
// present = delayed. Same code path either way (both just set scheduled_for).
const createJobSchema = baseJobSchema.extend({
  runAt: z.string().datetime().optional(), // ISO string -> delayed job
});

jobsRouter.post("/", async (req, res, next) => {
  try {
    const body = createJobSchema.parse(req.body);
    const scheduledFor = body.runAt ?? new Date().toISOString();

    // If the caller didn't pin a specific retry policy, inherit the
    // queue's configured default so "set it on the queue once" actually
    // applies to every job enqueued onto it, not just ones that pass
    // retryPolicyId explicitly.
    let retryPolicyId = body.retryPolicyId ?? null;
    let maxAttempts = body.maxAttempts;
    if (!retryPolicyId) {
      const q = await pool.query(`SELECT default_retry_policy_id FROM queues WHERE id = $1`, [
        body.queueId,
      ]);
      retryPolicyId = q.rows[0]?.default_retry_policy_id ?? null;
    }
    // The retry policy's max_attempts is what actually governs retry
    // behavior (see completeJobFailure) — if the caller didn't explicitly
    // override maxAttempts, keep the job's own column in sync with
    // whichever policy applies so the displayed "attempt/max" never lies
    // about how many attempts the job will actually get.
    if (maxAttempts === undefined && retryPolicyId) {
      const rp = await pool.query(`SELECT max_attempts FROM retry_policies WHERE id = $1`, [retryPolicyId]);
      maxAttempts = rp.rows[0]?.max_attempts ?? 3;
    }
    if (maxAttempts === undefined) maxAttempts = 3;

    const result = await pool.query(
      `INSERT INTO jobs (project_id, queue_id, job_type, payload, priority, max_attempts,
                          retry_policy_id, timeout_ms, idempotency_key, scheduled_for, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $10 > now() THEN 'scheduled' ELSE 'queued' END, $11)
       RETURNING *`,
      [
        body.projectId,
        body.queueId,
        body.jobType,
        body.payload,
        body.priority,
        maxAttempts,
        retryPolicyId,
        body.timeoutMs,
        body.idempotencyKey ?? null,
        scheduledFor,
        req.auth!.userId ?? null,
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// Batch: create N jobs atomically in one request (e.g. fan-out a CSV import).
const batchSchema = z.object({
  projectId: z.string().uuid(),
  queueId: z.string().uuid(),
  jobType: z.string().min(1),
  items: z.array(z.record(z.any())).min(1).max(1000),
  maxAttempts: z.number().int().min(0).default(3),
  priority: z.number().int().default(0),
});

jobsRouter.post("/batch", async (req, res, next) => {
  const client = await pool.connect();
  try {
    const body = batchSchema.parse(req.body);
    await client.query("BEGIN");

    const q = await client.query(`SELECT default_retry_policy_id FROM queues WHERE id = $1`, [
      body.queueId,
    ]);
    const retryPolicyId = q.rows[0]?.default_retry_policy_id ?? null;

    const inserted = [];
    for (const payload of body.items) {
      const r = await client.query(
        `INSERT INTO jobs (project_id, queue_id, job_type, payload, priority, max_attempts, retry_policy_id, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8) RETURNING id`,
        [body.projectId, body.queueId, body.jobType, payload, body.priority, body.maxAttempts, retryPolicyId, req.auth!.userId ?? null]
      );
      inserted.push(r.rows[0].id);
    }
    await client.query("COMMIT");
    res.status(201).json({ count: inserted.length, jobIds: inserted });
  } catch (err) {
    await client.query("ROLLBACK");
    next(err);
  } finally {
    client.release();
  }
});

// Recurring: creates a scheduled_jobs "template". The cron dispatcher
// (see worker/src/cronDispatcher.ts) polls this table and materializes
// a normal `jobs` row each time it fires.
const recurringSchema = z.object({
  projectId: z.string().uuid(),
  queueId: z.string().uuid(),
  name: z.string().min(1),
  jobType: z.string().min(1),
  payloadTemplate: z.record(z.any()).default({}),
  cronExpr: z.string().min(1),
  timezone: z.string().default("UTC"),
});

jobsRouter.post("/recurring", async (req, res, next) => {
  try {
    const body = recurringSchema.parse(req.body);
    // next_run_at computed by worker's cron lib in practice; placeholder "now" here,
    // the dispatcher recomputes on each fire using the cron expression.
    const result = await pool.query(
      `INSERT INTO scheduled_jobs (project_id, queue_id, name, job_type, payload_template, cron_expr, timezone, next_run_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now()) RETURNING *`,
      [body.projectId, body.queueId, body.name, body.jobType, body.payloadTemplate, body.cronExpr, body.timezone]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

jobsRouter.get("/", async (req, res, next) => {
  try {
    const { limit, offset, page } = parsePagination(req);
    const { queueId, status, jobType } = req.query as Record<string, string | undefined>;

    const params: unknown[] = [];
    let where = "1=1";
    if (queueId) {
      params.push(queueId);
      where += ` AND queue_id = $${params.length}`;
    }
    if (status) {
      params.push(status);
      where += ` AND status = $${params.length}`;
    }
    if (jobType) {
      params.push(`%${jobType}%`);
      where += ` AND job_type ILIKE $${params.length}`;
    }

    const total = await pool.query(`SELECT count(*)::int AS n FROM jobs WHERE ${where}`, params);
    params.push(limit, offset);
    const result = await pool.query(
      `SELECT id, queue_id, job_type, status, priority, attempt, max_attempts,
              scheduled_for, claimed_by, started_at, finished_at, last_error, created_at
       FROM jobs WHERE ${where}
       ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ data: result.rows, meta: pageMeta(page, limit, total.rows[0].n) });
  } catch (err) {
    next(err);
  }
});

jobsRouter.get("/:id", async (req, res, next) => {
  try {
    const job = await pool.query(`SELECT * FROM jobs WHERE id = $1`, [req.params.id]);
    if (job.rowCount === 0) throw new ApiError(404, "Job not found");

    const executions = await pool.query(
      `SELECT * FROM job_executions WHERE job_id = $1 ORDER BY attempt_number ASC`,
      [req.params.id]
    );
    const logs = await pool.query(
      `SELECT * FROM job_logs WHERE job_id = $1 ORDER BY created_at ASC LIMIT 500`,
      [req.params.id]
    );

    res.json({ ...job.rows[0], executions: executions.rows, logs: logs.rows });
  } catch (err) {
    next(err);
  }
});

jobsRouter.post("/:id/cancel", async (req, res, next) => {
  try {
    const result = await pool.query(
      `UPDATE jobs SET status = 'cancelled', finished_at = now()
       WHERE id = $1 AND status IN ('queued', 'scheduled') RETURNING *`,
      [req.params.id]
    );
    if (result.rowCount === 0) {
      throw new ApiError(409, "Job cannot be cancelled in its current state");
    }
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});
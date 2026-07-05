import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool";
import { parsePagination, pageMeta } from "../lib/pagination";

export const queuesRouter = Router();

const createSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().min(1),
  priority: z.number().int().default(0),
  concurrencyLimit: z.number().int().positive().default(5),
  retryPolicy: z
    .object({
      strategy: z.enum(["fixed", "linear", "exponential"]),
      maxAttempts: z.number().int().min(0).default(3),
      baseDelayMs: z.number().int().positive().default(1000),
      multiplier: z.number().positive().default(2),
      maxDelayMs: z.number().int().positive().default(3600000),
      jitter: z.boolean().default(true),
    })
    .optional(),
});

queuesRouter.post("/", async (req, res, next) => {
  const client = await pool.connect();
  try {
    const body = createSchema.parse(req.body);
    await client.query("BEGIN");

    let retryPolicyId: string | null = null;
    if (body.retryPolicy) {
      const rp = await client.query(
        `INSERT INTO retry_policies (project_id, name, strategy, max_attempts, base_delay_ms, multiplier, max_delay_ms, jitter)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [
          body.projectId,
          `${body.name}-default`,
          body.retryPolicy.strategy,
          body.retryPolicy.maxAttempts,
          body.retryPolicy.baseDelayMs,
          body.retryPolicy.multiplier,
          body.retryPolicy.maxDelayMs,
          body.retryPolicy.jitter,
        ]
      );
      retryPolicyId = rp.rows[0].id;
    }

    const queue = await client.query(
      `INSERT INTO queues (project_id, name, priority, concurrency_limit, default_retry_policy_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [body.projectId, body.name, body.priority, body.concurrencyLimit, retryPolicyId]
    );
    await client.query(`INSERT INTO queue_stats (queue_id) VALUES ($1)`, [queue.rows[0].id]);

    await client.query("COMMIT");
    res.status(201).json(queue.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    next(err);
  } finally {
    client.release();
  }
});

queuesRouter.get("/", async (req, res, next) => {
  try {
    const { limit, offset, page } = parsePagination(req);
    const projectId = req.query.projectId as string | undefined;
    const params: unknown[] = [];
    let where = "1=1";
    if (projectId) {
      params.push(projectId);
      where += ` AND q.project_id = $${params.length}`;
    }
    const total = await pool.query(`SELECT count(*)::int AS n FROM queues q WHERE ${where}`, params);
    params.push(limit, offset);
    const result = await pool.query(
      `SELECT q.*,
              COALESCE(s.queued_count, 0) AS queued_count,
              COALESCE(s.running_count, 0) AS running_count,
              COALESCE(s.completed_count, 0) AS completed_count,
              COALESCE(s.failed_count, 0) AS failed_count,
              COALESCE(s.dead_letter_count, 0) AS dead_letter_count
       FROM queues q
       LEFT JOIN (
         SELECT queue_id,
                count(*) FILTER (WHERE status IN ('queued','scheduled')) AS queued_count,
                count(*) FILTER (WHERE status IN ('claimed','running')) AS running_count,
                count(*) FILTER (WHERE status = 'completed') AS completed_count,
                count(*) FILTER (WHERE status = 'failed') AS failed_count,
                count(*) FILTER (WHERE status = 'dead_letter') AS dead_letter_count
         FROM jobs GROUP BY queue_id
       ) s ON s.queue_id = q.id
       WHERE ${where} ORDER BY q.priority DESC, q.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ data: result.rows, meta: pageMeta(page, limit, total.rows[0].n) });
  } catch (err) {
    next(err);
  }
});

queuesRouter.patch("/:id", async (req, res, next) => {
  try {
    const body = z
      .object({
        priority: z.number().int().optional(),
        concurrencyLimit: z.number().int().positive().optional(),
        isPaused: z.boolean().optional(),
      })
      .parse(req.body);

    const fields: string[] = [];
    const values: unknown[] = [];
    if (body.priority !== undefined) {
      values.push(body.priority);
      fields.push(`priority = $${values.length}`);
    }
    if (body.concurrencyLimit !== undefined) {
      values.push(body.concurrencyLimit);
      fields.push(`concurrency_limit = $${values.length}`);
    }
    if (body.isPaused !== undefined) {
      values.push(body.isPaused);
      fields.push(`is_paused = $${values.length}`);
    }
    if (fields.length === 0) return res.status(400).json({ error: "No fields to update" });

    values.push(req.params.id);
    const result = await pool.query(
      `UPDATE queues SET ${fields.join(", ")} WHERE id = $${values.length} RETURNING *`,
      values
    );
    if (result.rowCount === 0) return res.status(404).json({ error: "Queue not found" });
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// Pause / resume convenience endpoints (thin wrappers over PATCH).
queuesRouter.post("/:id/pause", async (req, res, next) => {
  try {
    const r = await pool.query(`UPDATE queues SET is_paused = true WHERE id = $1 RETURNING *`, [req.params.id]);
    res.json(r.rows[0]);
  } catch (err) {
    next(err);
  }
});
queuesRouter.post("/:id/resume", async (req, res, next) => {
  try {
    const r = await pool.query(`UPDATE queues SET is_paused = false WHERE id = $1 RETURNING *`, [req.params.id]);
    res.json(r.rows[0]);
  } catch (err) {
    next(err);
  }
});

queuesRouter.get("/:id/stats", async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT $1::uuid AS queue_id,
              count(*) FILTER (WHERE status IN ('queued','scheduled')) AS queued_count,
              count(*) FILTER (WHERE status IN ('claimed','running')) AS running_count,
              count(*) FILTER (WHERE status = 'completed') AS completed_count,
              count(*) FILTER (WHERE status = 'failed') AS failed_count,
              count(*) FILTER (WHERE status = 'dead_letter') AS dead_letter_count,
              avg(EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000) FILTER (WHERE status = 'completed') AS avg_duration_ms
       FROM jobs WHERE queue_id = $1`,
      [req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

queuesRouter.delete("/:id", async (req, res, next) => {
  try {
    const force = req.query.force === "true";
    const countResult = await pool.query(
      `SELECT count(*)::int AS n FROM jobs WHERE queue_id = $1`,
      [req.params.id]
    );
    const jobCount = countResult.rows[0].n;

    if (jobCount > 0 && !force) {
      return res.status(409).json({
        error: `Queue has ${jobCount} associated job(s). Deleting will permanently remove all job history, executions, logs, and DLQ entries for this queue.`,
        jobCount,
      });
    }

    const result = await pool.query(`DELETE FROM queues WHERE id = $1 RETURNING id`, [req.params.id]);
    if (result.rowCount === 0) return res.status(404).json({ error: "Queue not found" });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
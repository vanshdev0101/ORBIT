import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool";
import { claimJobsForQueue, markRunning } from "../lib/claim";
import { completeJobSuccess, completeJobFailure } from "../lib/completeJob";

export const workersRouter = Router();

workersRouter.post("/register", async (req, res, next) => {
  try {
    const body = z
      .object({
        projectId: z.string().uuid(),
        hostname: z.string(),
        pid: z.number().optional(),
        version: z.string().optional(),
        maxConcurrency: z.number().int().positive().default(10),
      })
      .parse(req.body);
    const result = await pool.query(
      `INSERT INTO workers (project_id, hostname, pid, version, max_concurrency)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [body.projectId, body.hostname, body.pid ?? null, body.version ?? null, body.maxConcurrency]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

workersRouter.post("/:id/heartbeat", async (req, res, next) => {
  try {
    const body = z
      .object({ activeJobs: z.number().int().min(0), cpuPct: z.number().optional(), memMb: z.number().optional() })
      .parse(req.body);
    await pool.query(`UPDATE workers SET last_seen_at = now() WHERE id = $1`, [req.params.id]);
    await pool.query(
      `INSERT INTO worker_heartbeats (worker_id, active_jobs, cpu_pct, mem_mb) VALUES ($1,$2,$3,$4)`,
      [req.params.id, body.activeJobs, body.cpuPct ?? null, body.memMb ?? null]
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// Graceful shutdown: mark draining so the dashboard shows it, dispatcher
// stops assigning new jobs to it; the worker process itself waits for
// in-flight jobs to finish before calling /offline.
workersRouter.post("/:id/drain", async (req, res, next) => {
  try {
    await pool.query(`UPDATE workers SET status = 'draining' WHERE id = $1`, [req.params.id]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
workersRouter.post("/:id/offline", async (req, res, next) => {
  try {
    await pool.query(`UPDATE workers SET status = 'offline' WHERE id = $1`, [req.params.id]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

workersRouter.get("/", async (req, res, next) => {
  try {
    const projectId = req.query.projectId as string | undefined;
    const result = await pool.query(
      projectId
        ? `SELECT * FROM workers WHERE project_id = $1 ORDER BY last_seen_at DESC`
        : `SELECT * FROM workers ORDER BY last_seen_at DESC`,
      projectId ? [projectId] : []
    );
    res.json({ data: result.rows });
  } catch (err) {
    next(err);
  }
});

// --- The claim/execute contract the worker service calls into ---

workersRouter.post("/:id/claim", async (req, res, next) => {
  try {
    const body = z.object({ queueId: z.string().uuid(), batchSize: z.number().int().positive().default(5) }).parse(
      req.body
    );
    const jobs = await claimJobsForQueue(body.queueId, req.params.id, body.batchSize);
    res.json({ data: jobs });
  } catch (err) {
    next(err);
  }
});

workersRouter.post("/:workerId/jobs/:jobId/start", async (req, res, next) => {
  try {
    const { attempt } = z.object({ attempt: z.number().int().positive() }).parse(req.body);
    const executionId = await markRunning(req.params.jobId, req.params.workerId, attempt);
    res.json({ executionId });
  } catch (err) {
    next(err);
  }
});

workersRouter.post("/:workerId/jobs/:jobId/complete", async (req, res, next) => {
  try {
    const { executionId, attempt, result } = z
      .object({ executionId: z.string().uuid(), attempt: z.number().int(), result: z.any().optional() })
      .parse(req.body);
    await completeJobSuccess({ jobId: req.params.jobId, executionId, attempt }, result);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

workersRouter.post("/:workerId/jobs/:jobId/fail", async (req, res, next) => {
  try {
    const { executionId, attempt, message, stack } = z
      .object({
        executionId: z.string().uuid(),
        attempt: z.number().int(),
        message: z.string(),
        stack: z.string().optional(),
      })
      .parse(req.body);

    const job = await pool.query(`SELECT retry_policy_id, max_attempts FROM jobs WHERE id = $1`, [
      req.params.jobId,
    ]);
    let policy = null;
    if (job.rows[0]?.retry_policy_id) {
      const rp = await pool.query(`SELECT * FROM retry_policies WHERE id = $1`, [job.rows[0].retry_policy_id]);
      if (rp.rowCount) {
        const r = rp.rows[0];
        policy = {
          strategy: r.strategy,
          max_attempts: r.max_attempts,
          base_delay_ms: r.base_delay_ms,
          multiplier: Number(r.multiplier),
          max_delay_ms: r.max_delay_ms,
          jitter: r.jitter,
        };
      }
    }

    await completeJobFailure(
      { jobId: req.params.jobId, executionId, attempt },
      { message, stack },
      policy
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

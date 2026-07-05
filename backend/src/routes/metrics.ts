import { Router } from "express";
import { pool } from "../db/pool";

export const metricsRouter = Router();

/**
 * Returns completed/failed job counts bucketed by hour for the last N
 * hours (default 24, max 168 = one week). Buckets with zero activity are
 * filled in explicitly — the dashboard chart needs a continuous 24-point
 * series, not just the hours where something happened to run.
 */
metricsRouter.get("/throughput", async (req, res, next) => {
  try {
    const hours = Math.min(168, Math.max(1, parseInt(String(req.query.hours ?? "24"), 10) || 24));
    const projectId = req.query.projectId as string | undefined;

    const params: unknown[] = [hours];
    let projectFilter = "";
    if (projectId) {
      params.push(projectId);
      projectFilter = `AND j.project_id = $${params.length}`;
    }

    const result = await pool.query(
      `SELECT
         date_trunc('hour', je.finished_at) AS bucket,
         count(*) FILTER (WHERE je.status = 'completed') AS completed,
         count(*) FILTER (WHERE je.status = 'failed') AS failed
       FROM job_executions je
       JOIN jobs j ON j.id = je.job_id
       WHERE je.finished_at > now() - ($1 || ' hours')::interval
         ${projectFilter}
       GROUP BY 1
       ORDER BY 1`,
      params
    );

    const byHour = new Map<string, { completed: number; failed: number }>();
    for (const row of result.rows) {
      byHour.set(new Date(row.bucket).toISOString(), {
        completed: Number(row.completed),
        failed: Number(row.failed),
      });
    }

    const now = new Date();
    now.setMinutes(0, 0, 0);
    const series: { hour: string; completed: number; failed: number }[] = [];
    for (let i = hours - 1; i >= 0; i--) {
      const bucket = new Date(now.getTime() - i * 3600_000);
      const key = bucket.toISOString();
      const found = byHour.get(key);
      series.push({ hour: key, completed: found?.completed ?? 0, failed: found?.failed ?? 0 });
    }

    res.json({ data: series });
  } catch (err) {
    next(err);
  }
});
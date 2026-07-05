import { Router } from "express";
import { pool } from "../db/pool";
import { parsePagination, pageMeta } from "../lib/pagination";
import { requeueFromDlq } from "../lib/completeJob";
import { ApiError } from "../middleware/errorHandler";

export const dlqRouter = Router();

dlqRouter.get("/", async (req, res, next) => {
  try {
    const { limit, offset, page } = parsePagination(req);
    const queueId = req.query.queueId as string | undefined;
    const params: unknown[] = [];
    let where = "1=1";
    if (queueId) {
      params.push(queueId);
      where += ` AND queue_id = $${params.length}`;
    }
    const total = await pool.query(`SELECT count(*)::int AS n FROM dead_letter_jobs WHERE ${where}`, params);
    params.push(limit, offset);
    const result = await pool.query(
      `SELECT * FROM dead_letter_jobs WHERE ${where} ORDER BY moved_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ data: result.rows, meta: pageMeta(page, limit, total.rows[0].n) });
  } catch (err) {
    next(err);
  }
});

dlqRouter.post("/:id/retry", async (req, res, next) => {
  try {
    const jobId = await requeueFromDlq(req.params.id);
    res.json({ jobId });
  } catch (err) {
    next(new ApiError(400, "Unable to requeue DLQ entry", (err as Error).message));
  }
});

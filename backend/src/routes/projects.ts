import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool";
import { parsePagination, pageMeta } from "../lib/pagination";

export const projectsRouter = Router();

const createSchema = z.object({ name: z.string().min(2), slug: z.string().min(2).regex(/^[a-z0-9-]+$/) });

projectsRouter.post("/", async (req, res, next) => {
  try {
    const body = createSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO projects (org_id, name, slug, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [req.auth!.orgId, body.name, body.slug, req.auth!.userId ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

projectsRouter.get("/", async (req, res, next) => {
  try {
    const { limit, offset, page } = parsePagination(req);
    const total = await pool.query(`SELECT count(*)::int AS n FROM projects WHERE org_id = $1`, [
      req.auth!.orgId,
    ]);
    const result = await pool.query(
      `SELECT * FROM projects WHERE org_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [req.auth!.orgId, limit, offset]
    );
    res.json({ data: result.rows, meta: pageMeta(page, limit, total.rows[0].n) });
  } catch (err) {
    next(err);
  }
});

projectsRouter.get("/:id", async (req, res, next) => {
  try {
    const result = await pool.query(`SELECT * FROM projects WHERE id = $1 AND org_id = $2`, [
      req.params.id,
      req.auth!.orgId,
    ]);
    if (result.rowCount === 0) return res.status(404).json({ error: "Project not found" });
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

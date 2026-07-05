import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { z } from "zod";
import { pool } from "../db/pool";
import { ApiError } from "../middleware/errorHandler";
import { requireAuth } from "../middleware/auth";

export const authRouter = Router();
const JWT_SECRET = process.env.JWT_SECRET ?? "dev-secret-change-me";

const registerSchema = z.object({
  orgName: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(8),
});

authRouter.post("/register", async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const org = await client.query(
        `INSERT INTO organizations (name) VALUES ($1) RETURNING id`,
        [body.orgName]
      );
      const passwordHash = await bcrypt.hash(body.password, 12);
      const user = await client.query(
        `INSERT INTO users (org_id, email, password_hash, role)
         VALUES ($1, $2, $3, 'owner') RETURNING id, email, role`,
        [org.rows[0].id, body.email, passwordHash]
      );
      await client.query("COMMIT");

      const token = signToken(user.rows[0].id, org.rows[0].id, "owner");
      res.status(201).json({ token, user: user.rows[0], org_id: org.rows[0].id });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    next(err);
  }
});

const loginSchema = z.object({ email: z.string().email(), password: z.string() });

authRouter.post("/login", async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const result = await pool.query(
      `SELECT id, org_id, email, password_hash, role FROM users WHERE email = $1`,
      [body.email]
    );
    if (result.rowCount === 0) throw new ApiError(401, "Invalid credentials");
    const user = result.rows[0];
    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) throw new ApiError(401, "Invalid credentials");

    const token = signToken(user.id, user.org_id, user.role);
    res.json({
      token,
      user: { id: user.id, email: user.email, role: user.role },
      org_id: user.org_id,
    });
  } catch (err) {
    next(err);
  }
});

// Lets the dashboard restore "who am I" after a page refresh without
// re-prompting login — the JWT already carries this, this just decodes
// and confirms it server-side rather than trusting a client-side decode.
authRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    if (req.auth?.via !== "jwt") {
      return res.status(400).json({ error: "This endpoint is for user sessions, not API keys" });
    }
    const result = await pool.query(`SELECT id, email, role, org_id FROM users WHERE id = $1`, [
      req.auth.userId,
    ]);
    if (result.rowCount === 0) throw new ApiError(404, "User not found");
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

// Issue a long-lived API key for worker processes / service-to-service calls.
authRouter.post("/api-keys", async (req, res, next) => {
  try {
    const { orgId, label } = z.object({ orgId: z.string().uuid(), label: z.string() }).parse(req.body);
    const rawKey = crypto.randomBytes(32).toString("hex");
    const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
    await pool.query(
      `INSERT INTO api_keys (org_id, key_hash, label) VALUES ($1, $2, $3)`,
      [orgId, keyHash, label]
    );
    res.status(201).json({ apiKey: rawKey });
  } catch (err) {
    next(err);
  }
});

function signToken(userId: string, orgId: string, role: string) {
  return jwt.sign({ userId, orgId, role }, JWT_SECRET, { expiresIn: "12h" });
}
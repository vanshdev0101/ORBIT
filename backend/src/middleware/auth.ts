import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { pool } from "../db/pool";
import crypto from "crypto";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: { orgId: string; userId?: string; role?: string; via: "jwt" | "apikey" };
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET ?? "dev-secret-change-me";

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (!header) return res.status(401).json({ error: "Missing Authorization header" });

    if (header.startsWith("Bearer ")) {
      const token = header.slice("Bearer ".length);
      const decoded = jwt.verify(token, JWT_SECRET) as {
        userId: string;
        orgId: string;
        role: string;
      };
      req.auth = { userId: decoded.userId, orgId: decoded.orgId, role: decoded.role, via: "jwt" };
      return next();
    }

    if (header.startsWith("ApiKey ")) {
      const rawKey = header.slice("ApiKey ".length);
      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const result = await pool.query(
        `SELECT org_id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL`,
        [keyHash]
      );
      if (result.rowCount === 0) return res.status(401).json({ error: "Invalid API key" });
      req.auth = { orgId: result.rows[0].org_id, via: "apikey" };
      return next();
    }

    return res.status(401).json({ error: "Unrecognized Authorization scheme" });
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired credentials" });
  }
}

/** RBAC guard — use after requireAuth. e.g. requireRole('admin','owner') */
export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.role || !roles.includes(req.auth.role)) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }
    next();
  };
}

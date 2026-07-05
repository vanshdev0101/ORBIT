import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";

export class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: any, req: Request, res: Response, next: NextFunction) {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: err.message, details: err.details ?? null });
  }

  if (err instanceof ZodError) {
    return res.status(400).json({
      error: "Validation failed",
      details: err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
  }

  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON in request body" });
  }

  if (err?.code === "23505") {
    return res.status(409).json({ error: "Conflict: resource already exists", detail: err.detail });
  }
  if (err?.code === "23503") {
    return res.status(400).json({ error: "Invalid reference to related resource", detail: err.detail });
  }
  if (err?.code === "22P02") {
    return res.status(400).json({ error: "Invalid ID format" });
  }

  console.error("[unhandled error]", err);
  return res.status(500).json({ error: "Internal server error" });
}
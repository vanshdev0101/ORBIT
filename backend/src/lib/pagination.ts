import { Request } from "express";

export interface PageParams {
  limit: number;
  offset: number;
  page: number;
}

/** Parses ?page & ?limit query params with sane bounds (max page size 100). */
export function parsePagination(req: Request): PageParams {
  const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
}

export function pageMeta(page: number, limit: number, total: number) {
  return { page, limit, total, total_pages: Math.max(1, Math.ceil(total / limit)) };
}

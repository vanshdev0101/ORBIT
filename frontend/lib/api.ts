import { useEffect, useRef, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost:4000/api";

export async function apiFetch(path: string, opts: RequestInit = {}) {
  const token = typeof window !== "undefined" ? localStorage.getItem("token") : null;
  const res = await fetch(`${API_BASE}${path}`, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

export interface AuthResult {
  token: string;
  user: { id: string; email: string; role: string };
  org_id: string;
}

export interface ApiValidationError extends Error {
  details?: { path: string; message: string }[];
}

async function authRequest(path: string, body: unknown): Promise<AuthResult> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: ApiValidationError = new Error(data.error ?? `Request failed: ${res.status}`);
    err.details = data.details;
    throw err;
  }
  return data;
}

export async function login(email: string, password: string): Promise<AuthResult> {
  const result = await authRequest("/auth/login", { email, password });
  await persistSession(result);
  return result;
}

export async function register(orgName: string, email: string, password: string): Promise<AuthResult> {
  const result = await authRequest("/auth/register", { orgName, email, password });
  await persistSession(result);
  return result;
}

export function logout() {
  localStorage.removeItem("token");
  localStorage.removeItem("orgId");
  localStorage.removeItem("projectId");
}

async function persistSession(result: AuthResult) {
  localStorage.setItem("token", result.token);
  localStorage.setItem("orgId", result.org_id);
  await ensureDefaultProject();
}

export async function ensureDefaultProject(): Promise<string> {
  const existing = localStorage.getItem("projectId");
  if (existing) return existing;

  const projects = await apiFetch("/projects?limit=1");
  if (projects.data?.length) {
    localStorage.setItem("projectId", projects.data[0].id);
    return projects.data[0].id;
  }

  const created = await apiFetch("/projects", {
    method: "POST",
    body: JSON.stringify({ name: "Default", slug: "default" }),
  });
  localStorage.setItem("projectId", created.id);
  return created.id;
}

export async function getCurrentUser() {
  return apiFetch("/auth/me");
}

export function usePolling<T>(path: string | null, intervalMs = 5000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval>>();

  const load = async () => {
    if (!path) return;
    try {
      const result = await apiFetch(path);
      setData(result);
      setError(null);
    } catch (err: any) {
      setError(err.message);
    }
  };

  useEffect(() => {
    if (!path) return;
    load();
    timer.current = setInterval(load, intervalMs);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, intervalMs]);

  return { data, error, refetch: load };
}
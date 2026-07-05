/**
 * Job handler registry. Each key corresponds to a `job_type` value on the
 * `jobs` table. Handlers should be idempotent where possible — since a
 * worker crash between "job completes" and "API records completion" will
 * cause the job to be retried, a handler that e.g. sends an email should
 * check/record externally whether it already ran (idempotency_key on the
 * job is intended for exactly this).
 */
export type JobHandler = (payload: any) => Promise<unknown>;

export const handlers: Record<string, JobHandler> = {
  "example.echo": async (payload) => {
    return { echoed: payload };
  },

  "example.http_fetch": async (payload: { url: string }) => {
    const axios = require("axios");
    const res = await axios.get(payload.url, { timeout: 10_000 });
    return { status: res.status, bytes: JSON.stringify(res.data).length };
  },

  "example.flaky": async (payload: { failRate?: number }) => {
    // Useful for exercising the retry/backoff/DLQ path end-to-end.
    if (Math.random() < (payload.failRate ?? 0.5)) {
      throw new Error("Simulated transient failure");
    }
    return { ok: true };
  },
};

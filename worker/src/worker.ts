import "dotenv/config";
import axios from "axios";
import { handlers } from "./handlers";

const API_BASE = process.env.API_BASE ?? "http://localhost:4000/api";
const API_KEY = process.env.API_KEY ?? "";
const PROJECT_ID = process.env.PROJECT_ID!;
const QUEUE_IDS = (process.env.QUEUE_IDS ?? "").split(",").filter(Boolean);
const MAX_CONCURRENCY = Number(process.env.MAX_CONCURRENCY ?? 10);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 1000);
const HEARTBEAT_INTERVAL_MS = Number(process.env.HEARTBEAT_INTERVAL_MS ?? 5000);

const api = axios.create({
  baseURL: API_BASE,
  headers: { Authorization: `ApiKey ${API_KEY}` },
});

let workerId: string;
let draining = false;
let inFlight = 0;
const inFlightJobs = new Set<Promise<void>>();

async function main() {
  const reg = await api.post("/workers/register", {
    projectId: PROJECT_ID,
    hostname: require("os").hostname(),
    pid: process.pid,
    version: "1.0.0",
    maxConcurrency: MAX_CONCURRENCY,
  });
  workerId = reg.data.id;
  console.log(`[worker ${workerId}] registered, polling queues: ${QUEUE_IDS.join(", ")}`);

  const heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
  const pollTimer = setInterval(pollLoop, POLL_INTERVAL_MS);

  process.on("SIGTERM", () => shutdown(heartbeatTimer, pollTimer));
  process.on("SIGINT", () => shutdown(heartbeatTimer, pollTimer));
}

async function sendHeartbeat() {
  try {
    await api.post(`/workers/${workerId}/heartbeat`, { activeJobs: inFlight });
  } catch (err) {
    console.error("[worker] heartbeat failed", (err as Error).message);
  }
}

/**
 * Each tick: if we have concurrency headroom, ask the API to atomically
 * claim a batch of jobs per queue, then fire them off concurrently.
 * Never claims more than (MAX_CONCURRENCY - inFlight) at once, so a slow
 * queue backlog can't overload this process.
 */
async function pollLoop() {
  if (draining) return;
  const headroom = MAX_CONCURRENCY - inFlight;
  if (headroom <= 0) return;

  for (const queueId of QUEUE_IDS) {
    if (inFlight >= MAX_CONCURRENCY) break;
    try {
      const { data } = await api.post(`/workers/${workerId}/claim`, {
        queueId,
        batchSize: Math.min(headroom, 5),
      });
      for (const job of data.data) {
        inFlight++;
        const p = executeJob(job).finally(() => {
          inFlight--;
          inFlightJobs.delete(p);
        });
        inFlightJobs.add(p);
      }
    } catch (err) {
      console.error(`[worker] claim failed for queue ${queueId}`, (err as Error).message);
    }
  }
}

async function executeJob(job: {
  id: string;
  job_type: string;
  payload: unknown;
  attempt: number;
  timeout_ms: number;
}) {
  const { data: startData } = await api.post(`/workers/${workerId}/jobs/${job.id}/start`, {
    attempt: job.attempt,
  });
  const executionId = startData.executionId;

  const handler = handlers[job.job_type];
  if (!handler) {
    await api.post(`/workers/${workerId}/jobs/${job.id}/fail`, {
      executionId,
      attempt: job.attempt,
      message: `No handler registered for job_type "${job.job_type}"`,
    });
    return;
  }

  try {
    const result = await withTimeout(handler(job.payload), job.timeout_ms);
    await api.post(`/workers/${workerId}/jobs/${job.id}/complete`, {
      executionId,
      attempt: job.attempt,
      result,
    });
  } catch (err: any) {
    await api.post(`/workers/${workerId}/jobs/${job.id}/fail`, {
      executionId,
      attempt: job.attempt,
      message: err?.message ?? String(err),
      stack: err?.stack,
    });
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Job timed out after ${ms}ms`)), ms)),
  ]);
}

/**
 * Graceful shutdown: stop claiming new work immediately, tell the API
 * we're draining (so the dashboard reflects it and other workers can
 * pick up slack), then wait for in-flight jobs to actually finish
 * before exiting. This is what prevents "kill -9 mid-job" style
 * partial-execution bugs during deploys.
 */
async function shutdown(heartbeatTimer: NodeJS.Timeout, pollTimer: NodeJS.Timeout) {
  console.log(`[worker ${workerId}] draining, waiting on ${inFlight} in-flight job(s)...`);
  draining = true;
  clearInterval(pollTimer);
  try {
    await api.post(`/workers/${workerId}/drain`);
  } catch {
    /* best effort */
  }

  await Promise.allSettled(Array.from(inFlightJobs));

  clearInterval(heartbeatTimer);
  try {
    await api.post(`/workers/${workerId}/offline`);
  } catch {
    /* best effort */
  }
  console.log(`[worker ${workerId}] shutdown complete`);
  process.exit(0);
}

main().catch((err) => {
  console.error("[worker] fatal startup error", err);
  process.exit(1);
});

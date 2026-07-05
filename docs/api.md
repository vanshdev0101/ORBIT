# API Documentation

Base URL: `http://localhost:4000/api`
All endpoints except `/auth/*` require `Authorization: Bearer <jwt>` (dashboard/users)
or `Authorization: ApiKey <key>` (workers/services).

All list endpoints support `?page=1&limit=20` (max `limit`: 100) and return:
```json
{ "data": [...], "meta": { "page": 1, "limit": 20, "total": 42, "total_pages": 3 } }
```
Errors are structured JSON: `{ "error": "message", "details": ... }` with an
appropriate HTTP status (400 validation, 401/403 auth, 404 not found, 409
conflict, 500 server error).

---

## Auth

| Method | Path | Description |
|---|---|---|
| POST | `/auth/register` | Create an org + owner user. Body: `{ orgName, email, password }` → `{ token, user, org_id }` |
| POST | `/auth/login` | Body: `{ email, password }` → `{ token }` |
| POST | `/auth/api-keys` | Issue a worker API key. Body: `{ orgId, label }` → `{ apiKey }` (shown once) |

## Projects

| Method | Path | Description |
|---|---|---|
| POST | `/projects` | `{ name, slug }` |
| GET | `/projects` | Paginated list for the caller's org |
| GET | `/projects/:id` | Detail |

## Queues

| Method | Path | Description |
|---|---|---|
| POST | `/queues` | `{ projectId, name, priority?, concurrencyLimit?, retryPolicy? }` |
| GET | `/queues?projectId=` | Paginated list, includes live stats |
| PATCH | `/queues/:id` | Partial update: `{ priority?, concurrencyLimit?, isPaused? }` |
| POST | `/queues/:id/pause` | Pause claiming for this queue |
| POST | `/queues/:id/resume` | Resume claiming |
| GET | `/queues/:id/stats` | Live rolling counters (computed on read via `GROUP BY` over `jobs`, not stored) |
| DELETE | `/queues/:id` | Delete a queue. Blocks with `409` if jobs exist (returns `jobCount`) — pass `?force=true` to delete anyway, which cascades to all jobs, executions, logs, and DLQ entries for that queue. `404` if the queue doesn't exist. |

`retryPolicy` shape:
```json
{ "strategy": "exponential", "maxAttempts": 5, "baseDelayMs": 1000, "multiplier": 2, "maxDelayMs": 3600000, "jitter": true }
```

## Jobs

| Method | Path | Description |
|---|---|---|
| POST | `/jobs` | Create immediate or delayed job (see below) |
| POST | `/jobs/batch` | Create up to 1000 jobs atomically |
| POST | `/jobs/recurring` | Create a cron-based recurring job template |
| GET | `/jobs?queueId=&status=&jobType=` | Paginated, filterable list |
| GET | `/jobs/:id` | Full detail incl. execution history + logs |
| POST | `/jobs/:id/cancel` | Cancel a queued/scheduled job |

**Create job** — `POST /jobs`:
```json
{
  "projectId": "uuid", "queueId": "uuid", "jobType": "email.send",
  "payload": { "to": "a@b.com" },
  "priority": 0, "maxAttempts": 3, "timeoutMs": 30000,
  "idempotencyKey": "optional-caller-supplied-key",
  "runAt": "2026-07-05T10:00:00Z"
}
```
Omit `runAt` for an immediate job; include a future ISO timestamp for a
delayed job. `idempotencyKey` is unique per queue — a duplicate returns
`409 Conflict` instead of creating a second job, so retried client
requests are safe to replay.

Only registered `job_type` values will actually execute — see
`worker/src/handlers.ts` for the current registry (`example.echo`,
`example.http_fetch`, `example.flaky`). A job created with any other
`jobType` will retry until `maxAttempts` is exhausted, always failing with
`No handler registered for job_type "..."`, then move to the dead-letter
queue. This is expected behavior, not a bug — new job types require adding
a handler to the registry first.

**Batch** — `POST /jobs/batch`:
```json
{ "projectId": "uuid", "queueId": "uuid", "jobType": "csv.row", "items": [{"row": 1}, {"row": 2}] }
```

**Recurring** — `POST /jobs/recurring`:
```json
{ "projectId": "uuid", "queueId": "uuid", "name": "nightly-report", "jobType": "report.generate", "cronExpr": "0 2 * * *", "timezone": "Asia/Kolkata" }
```

## Workers

| Method | Path | Description |
|---|---|---|
| POST | `/workers/register` | Called on worker startup |
| POST | `/workers/:id/heartbeat` | `{ activeJobs, cpuPct?, memMb? }` |
| POST | `/workers/:id/drain` | Mark draining (graceful shutdown started) |
| POST | `/workers/:id/offline` | Mark offline (shutdown complete) |
| GET | `/workers?projectId=` | Fleet status for dashboard |
| POST | `/workers/:id/claim` | `{ queueId, batchSize }` — atomically claim jobs |
| POST | `/workers/:workerId/jobs/:jobId/start` | `{ attempt }` → `{ executionId }` |
| POST | `/workers/:workerId/jobs/:jobId/complete` | `{ executionId, attempt, result? }` |
| POST | `/workers/:workerId/jobs/:jobId/fail` | `{ executionId, attempt, message, stack? }` |

Note: `/workers/:id/offline` is only called on graceful shutdown
(`SIGTERM`/`SIGINT`). Killing a worker process abruptly (e.g. force-closing
a terminal) leaves it marked `online` in the DB with a stale
`last_seen_at`, until the stale-claim reaper's heartbeat-timeout logic
catches it — this can cause `Workers Online` counts to temporarily disagree
with the Worker Fleet table's per-row `unresponsive` indicator if the
reaper hasn't run recently. See `architecture.md` for the reaper's role.

## Dead Letter Queue

| Method | Path | Description |
|---|---|---|
| GET | `/dlq?queueId=` | Paginated permanently-failed jobs |
| POST | `/dlq/:id/retry` | Re-queue a DLQ entry with a fresh attempt counter |

## Example: end-to-end curl walkthrough

```bash
# 1. Register and grab a JWT
TOKEN=$(curl -s -X POST localhost:4000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"orgName":"Acme","email":"me@acme.com","password":"supersecret"}' | jq -r .token)

# 2. Create a project
PROJECT_ID=$(curl -s -X POST localhost:4000/api/projects \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Main","slug":"main"}' | jq -r .id)

# 3. Create a queue with exponential backoff
QUEUE_ID=$(curl -s -X POST localhost:4000/api/queues \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"projectId\":\"$PROJECT_ID\",\"name\":\"emails\",\"concurrencyLimit\":10,
       \"retryPolicy\":{\"strategy\":\"exponential\",\"maxAttempts\":5,\"baseDelayMs\":1000,\"multiplier\":2}}" \
  | jq -r .id)

# 4. Enqueue a job
curl -X POST localhost:4000/api/jobs \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"projectId\":\"$PROJECT_ID\",\"queueId\":\"$QUEUE_ID\",\"jobType\":\"example.echo\",\"payload\":{\"hello\":\"world\"}}"

# 5. Delete a queue (blocks if jobs exist; add ?force=true to override)
curl -X DELETE "localhost:4000/api/queues/$QUEUE_ID" \
  -H "Authorization: Bearer $TOKEN"
```
# Distributed Job Scheduler

A production-inspired distributed job scheduling platform: REST API,
Postgres-backed atomic job claiming, a worker service with graceful
shutdown, retry/backoff strategies, a Dead Letter Queue, and a live
ops dashboard.

```
job-scheduler/
├── backend/    Express + TypeScript REST API
├── worker/     Worker process, cron dispatcher, stale-claim reaper
├── frontend/   Next.js ops dashboard
├── db/         Postgres schema
├── tests/      Jest unit + integration tests
└── docs/       architecture.md, er-diagram.md, api.md, design-decisions.md
```

See `docs/architecture.md` for the system diagram and component
responsibilities, `docs/er-diagram.md` for the schema and its rationale,
`docs/api.md` for full endpoint documentation, and
`docs/design-decisions.md` for the trade-offs behind each major choice.

## Prerequisites

- Node.js 18+
- PostgreSQL 15+

This repo is an npm workspace (`backend`, `worker`, `frontend`). Run
`npm install` once from the repo root — it installs and links all three.

```bash
npm install
```

## 1. Database

```bash
createdb scheduler
psql scheduler < db/schema.sql
```

## 2. Backend API

```bash
cd backend
cp .env.example .env   # set DATABASE_URL, JWT_SECRET
npm run dev             # http://localhost:4000
```

## 3. Worker service

Run three separate processes (each can also be scaled to multiple
replicas independently):

```bash
cd worker
cp .env.example .env   # set DATABASE_URL, API_BASE, API_KEY, PROJECT_ID, QUEUE_IDS

npm run dev      # the worker itself: polls, claims, executes jobs
npm run cron     # recurring-job dispatcher (singleton via advisory lock)
npm run reaper   # reclaims jobs from workers that died mid-execution
```

To get an API key for the worker to authenticate with, register a user
via the API first (`POST /api/auth/register`), then:

```bash
curl -X POST localhost:4000/api/auth/api-keys \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"orgId":"<org-id-from-register>","label":"worker-1"}'
```

## 4. Dashboard

```bash
cd frontend
cp .env.example .env.local   # set NEXT_PUBLIC_API_BASE
npm run dev                   # http://localhost:3000
```

## 5. Tests

From the repo root (jest runs across the whole workspace):

```bash
npm test              # unit tests: retry backoff, lifecycle rules

# Integration test for atomic claiming (requires a real Postgres):
createdb scheduler_test
psql scheduler_test < db/schema.sql
TEST_DATABASE_URL=postgres://localhost/scheduler_test npm test -- claim.integration
```

## Quick smoke test end-to-end

1. Register → get a JWT (`docs/api.md` has the full curl walkthrough).
2. Create a project, then a queue with an exponential retry policy.
3. `POST /api/jobs` with `jobType: "example.flaky"` — this handler is
   built into the worker specifically to fail ~50% of the time, so you
   can watch retries and (eventually) a DLQ entry appear live on the
   dashboard.
4. Open the dashboard and watch the job move through
   `queued → claimed → running → completed|queued(retry)|dead_letter`.

## Feature coverage

- ✅ Auth, projects, multi-queue-per-project
- ✅ Queue config: priority, concurrency limit, retry policy, pause/resume, stats
- ✅ Immediate, delayed, scheduled(via delay), recurring (cron), batch jobs
- ✅ Worker: polling, atomic claim, concurrent execution, heartbeats, graceful shutdown
- ✅ Full lifecycle incl. retries and DLQ
- ✅ Fixed / linear / exponential backoff with jitter
- ✅ Execution logs, retry history, worker assignment, timestamps, metrics
- ✅ Dashboard: queue health, job explorer, worker fleet, DLQ w/ retry, live polling
- ✅ Bonus: distributed locking (advisory locks for cron singleton),
  rate-limit field reserved on queues, RBAC role column + middleware,
  parent_job_id reserved for workflow dependencies
- ⏳ Not implemented (documented as future work): WebSocket live updates,
  AI-generated failure summaries, queue sharding

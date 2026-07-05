# Architecture

## System overview

```
                              ┌─────────────────────┐
                              │      Dashboard        │
                              │   (Next.js, polling)  │
                              └──────────┬───────────┘
                                         │ REST (JWT)
                                         ▼
┌────────────┐   REST (JWT / API Key)  ┌───────────────────────────┐
│   Clients   │ ───────────────────────▶│        API Service          │
│ (services   │                         │   Express + TypeScript      │
│ creating    │◀─────────────────────── │  auth · projects · queues   │
│  jobs)      │                         │  jobs · workers · DLQ       │
└────────────┘                         └──────────────┬─────────────┘
                                                       │
                              ┌────────────────────────┼────────────────────────┐
                              ▼                        ▼                        ▼
                    ┌──────────────────┐   ┌──────────────────────┐  ┌──────────────────┐
                    │   PostgreSQL       │   │   Worker Service(s)    │  │  Cron Dispatcher   │
                    │ (single source of  │◀──│  poll → claim → run    │  │ (leader-elected     │
                    │  truth for all     │   │  → heartbeat → report  │  │  via advisory lock) │
                    │  job state)        │   │  → graceful shutdown   │  └──────────────────┘
                    └──────────────────┘   └──────────────────────┘
                              ▲                        │
                              │                        ▼
                              │              ┌──────────────────────┐
                              └──────────────│   Stale-Claim Reaper   │
                                             │ (reclaims jobs from     │
                                             │  dead workers)          │
                                             └──────────────────────┘
```

## Components

**API Service** — stateless Express/TypeScript process. Owns all writes to
Postgres and is the only thing workers and the dashboard talk to. Being
stateless means it horizontally scales trivially behind a load balancer;
all coordination lives in the database (claims, locks, counters), not in
process memory.

**Worker Service** — a separate deployable process (can run N replicas).
Each instance:
1. Polls its assigned queues on an interval.
2. Calls `POST /workers/:id/claim` to atomically pull a batch of jobs —
   the actual claim logic (`SELECT ... FOR UPDATE SKIP LOCKED`) lives in
   the API/DB layer, not the worker, so correctness doesn't depend on
   every worker implementation being trusted or bug-free.
3. Executes claimed jobs concurrently up to its own `MAX_CONCURRENCY`,
   dispatching to a `job_type → handler` registry.
4. Sends heartbeats every few seconds.
5. On `SIGTERM`/`SIGINT`, stops polling, tells the API it's draining, and
   waits for in-flight jobs before exiting — no job is killed mid-execution
   during a routine deploy.

**Cron Dispatcher** — a small singleton process that ticks every 10s,
finds due `scheduled_jobs` rows, and inserts a normal `jobs` row for each.
It uses `pg_try_advisory_xact_lock` so if two instances are deployed for
HA, only one actually dispatches per tick — the other no-ops instead of
double-firing the same cron job.

**Stale-Claim Reaper** — a periodic sweep that marks workers "offline" if
they've missed heartbeats, then requeues (or dead-letters, if attempts are
exhausted) any job still marked `claimed`/`running` against a dead worker.
This is what makes the system tolerant of a worker process being killed
mid-job (crash, OOM, host failure) rather than losing that job silently.

**Dashboard** — Next.js app, polls the REST API on 4-6s intervals per
panel. No separate backend-for-frontend; it talks to the same API workers
and services use. See `design-decisions.md` for why polling over
WebSockets for v1.

## Why this shape

- **Everything coordinates through Postgres, not through worker-to-worker
  communication.** There's no leader/follower worker topology, no shared
  in-memory queue, no message broker to run and monitor separately.
  `SELECT FOR UPDATE SKIP LOCKED` gives us broker-grade exactly-once
  claiming semantics using infrastructure we already need to run anyway.
- **API and Worker are separate deployables** so they scale independently:
  a spike in job volume needs more workers, not necessarily more API
  capacity, and vice versa for a spike in dashboard/API traffic.
- **The job lifecycle is a single table's `status` column**, not spread
  across multiple tables' existence/absence. That keeps "what state is
  this job in" a single indexed lookup rather than a join across several
  tables to reconstruct state.

# Design Decisions & Trade-offs

## 1. Postgres as the queue, not a dedicated broker (Redis/RabbitMQ/Kafka)

**Decision:** use `SELECT ... FOR UPDATE SKIP LOCKED` on a plain table
instead of Redis or a message broker.

**Why:** the assignment already requires a rich relational schema (retry
history, DLQ, worker fleet, logs) that a broker doesn't give you for
free — you'd run Postgres *and* a broker and keep them consistent. `SKIP
LOCKED` gives genuinely atomic, exactly-once claiming without that second
moving part.

**Trade-off accepted:** a dedicated broker will out-throughput Postgres
at very high volumes (tens of thousands of jobs/sec) because polling +
row locking has more overhead than a purpose-built queue's push model.
For this project's scale (and most real internal job systems, which run
in the hundreds/thousands per second, not broker-scale), that's the right
trade. If throughput ever became the bottleneck, the claim path is
isolated enough (`backend/src/lib/claim.ts`) to swap for a Redis-backed
implementation without touching the rest of the system.

## 2. Polling over WebSockets for the dashboard (v1)

**Decision:** the dashboard polls REST endpoints every 4-6 seconds rather
than subscribing over WebSockets.

**Why:** polling is simpler to reason about, trivially horizontally
scales (no sticky sessions, no connection state to manage across API
replicas), and degrades gracefully (a missed poll just means slightly
stale data, not a broken UI). For an ops dashboard where "a few seconds
of staleness" is completely acceptable, the operational simplicity wins.

**Trade-off accepted:** true push-based updates (sub-second) and lower
request volume at scale are the WebSocket path's advantages. This is the
first bonus feature I'd add given more time — the `usePolling` hook is
deliberately the *only* place components read live data from, so
swapping its internals for a WebSocket subscription requires no changes
to any panel component.

## 3. Soft concurrency limits instead of a hard distributed quota

**Decision:** `queues.concurrency_limit` is enforced by counting
currently-claimed/running jobs *before* claiming more, not with a global
lock across the whole claim operation for a queue.

**Why:** a hard quota (e.g. `pg_advisory_xact_lock` per queue around the
entire claim) would serialize all claiming for a busy queue across every
worker, becoming a throughput bottleneck exactly when you have the most
workers trying to help. The soft check means, in the worst case, a queue
can briefly exceed its limit by up to (worker count − 1) jobs during a
race — acceptable because `concurrency_limit` is a backpressure knob
(protect a downstream API from being hammered), not a hard resource cap.
`claim.ts` documents exactly how to switch to the hard version if a given
queue needs it.

## 4. One `jobs` table for all job kinds vs. five separate tables

**Decision:** immediate, delayed, scheduled-fire, and batch jobs are all
just rows in `jobs`; only recurring jobs get a second table
(`scheduled_jobs`) for their template.

**Why:** covered in `er-diagram.md` — they share the entire downstream
lifecycle (claiming, retries, execution history, DLQ, dashboard). Keeping
them in one table means one index, one state machine, one place retry
logic lives, instead of duplicating that logic five times.

**Trade-off accepted:** the `jobs` table carries a few columns that only
some rows use (`cron_expr` is null except on legacy/rare cases,
`parent_job_id` mostly null pre-workflow-dependencies). That's a small
amount of nullable-column sparsity in exchange for a single, simpler
lifecycle implementation — worth it here.

## 5. Idempotent job creation via a partial unique index, not application-side locking

**Decision:** `idempotencyKey` uniqueness is enforced by Postgres
(`UNIQUE (queue_id, idempotency_key) WHERE idempotency_key IS NOT NULL`)
and surfaces as a `409` on the API, rather than a `SELECT` check before
insert.

**Why:** a check-then-insert has a race window between two concurrent
requests with the same key. Letting the database's unique constraint be
the source of truth means the *only* correct outcome is possible, at the
cost of the API needing to catch a `23505` error and translate it to a
clean `409` (already handled centrally in `errorHandler.ts`).

## 6. Idempotency at the job-record level, not inside every handler

**Decision:** the platform guarantees a job is *claimed* exactly once,
and gives handlers `idempotencyKey`/`attempt` to use, but does not force
every handler to be idempotent.

**Why:** true end-to-end idempotency (e.g. "don't send the email twice
even if the worker process itself crashes after sending but before
reporting success") is a property of the *handler's side effect*, which
the platform can't enforce generically — sending an email and writing a
database row have different idempotency strategies. The platform's
contract is: "we will retry your handler if it fails or a worker dies
mid-execution; make your handler safe to run more than once if that
matters for your use case." This is documented directly in
`worker/src/handlers.ts`.

## 7. Retry/backoff computed synchronously at failure time, not by a separate scheduler sweep

**Decision:** when a job fails, `completeJobFailure` computes the next
`scheduled_for` immediately and writes it in the same transaction that
records the failure — there's no separate "retry scheduler" process
scanning for jobs to re-arm.

**Why:** fewer moving parts, and no window where a failed job sits in an
ambiguous state waiting for a sweep to notice it. The normal claim query
(`scheduled_for <= now()`) already picks the retried job back up exactly
like any other queued job — no special-casing needed.

## 8. Stale-claim reaper as a separate process, not baked into the API

**Decision:** the reaper that reclaims jobs from dead workers runs as its
own periodic process rather than being triggered inline by API requests.

**Why:** it needs to run even if no API traffic is happening (a job
stuck for 10 minutes should be reclaimed regardless of whether anyone is
hitting the API), and coupling it to request handling would make its
timing unpredictable. Running it standalone also means it can be scaled
to exactly one leader-elected instance (same advisory-lock pattern as the
cron dispatcher) without complicating the API's own scaling.

## 9. Queue stats computed live via GROUP BY, not maintained as a denormalized counter

**Original design intent:** `queue_stats` was meant to be an incrementally-maintained
denormalized table, updated by the same transactions that change `jobs.status`,
to avoid a full aggregate scan on every dashboard poll.

**What was actually found during testing:** no code path ever incremented
`queue_stats` after its zero-initialization at queue-creation time
(`POST /queues`). `GET /queues` and `GET /queues/:id/stats` read directly from
this permanently-frozen table, so every queue's stat columns displayed `0`
regardless of real job activity — a live bug, caught by manually creating a
queue, running jobs through to completion, and checking whether the
dashboard's counts actually moved.

**Fix applied:** both endpoints now compute counts live via a `GROUP BY
status` aggregate over `jobs` (`COUNT(*) FILTER (WHERE status = ...)`),
matching the "queue_stats is not the source of truth" principle the project
intended from the start. The `queue_stats` table itself is left in the schema
(dropping it would require a migration) but is no longer read from; the
`INSERT INTO queue_stats` in `POST /queues` is similarly inert.

**Trade-off accepted:** a live `GROUP BY` re-scans `jobs` per request instead
of an O(1) counter read. `idx_jobs_queue_status` already exists and covers
this aggregate efficiently at the project's expected scale (hundreds/
thousands of jobs, not millions) — see §1 above for the same scale
reasoning applied to the claim path. If this ever needed to scale to
millions of jobs per queue, re-introducing incremental counters (updated
inside `completeJobSuccess`/`completeJobFailure`'s existing transactions)
would be the natural next step — the `queue_stats` table is still there,
unused, ready for that.

## 10. Queue deletion requires an explicit force flag when jobs exist

**Decision:** `DELETE /queues/:id` first counts associated jobs; if any
exist, it returns `409` with the count instead of deleting, unless the
caller passes `?force=true`.

**Why:** the schema's FK from `jobs.queue_id` to `queues.id` is `ON DELETE
CASCADE` (confirmed in `schema.sql`), meaning an unguarded delete would
silently destroy every job, execution record, log line, and DLQ entry for
that queue with no warning and no recovery. For an ops tool whose whole
purpose is preserving job history and reliability guarantees, a silent
cascading delete on a single button click is the wrong default.

**Trade-off accepted:** this is an application-level guard, not a database
constraint — a direct SQL `DELETE` or a future API client that skips the
count check would still cascade-delete unconditionally. Enforcing this at
the DB level would require changing the FK to `ON DELETE RESTRICT` and
having the API explicitly cascade-delete children first, which is a schema
migration outside today's scope.
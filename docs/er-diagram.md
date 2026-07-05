# Entity-Relationship Diagram

Paste this into https://mermaid.live to render, or view directly in any
Mermaid-aware Markdown viewer (GitHub renders it natively).

```mermaid
erDiagram
    ORGANIZATIONS ||--o{ USERS : has
    ORGANIZATIONS ||--o{ API_KEYS : issues
    ORGANIZATIONS ||--o{ PROJECTS : owns
    PROJECTS ||--o{ QUEUES : contains
    PROJECTS ||--o{ RETRY_POLICIES : defines
    PROJECTS ||--o{ WORKERS : runs
    PROJECTS ||--o{ JOBS : contains
    PROJECTS ||--o{ SCHEDULED_JOBS : contains
    QUEUES ||--o{ JOBS : holds
    QUEUES ||--o| QUEUE_STATS : aggregates
    QUEUES ||--o{ SCHEDULED_JOBS : targets
    QUEUES ||--o| RETRY_POLICIES : "default policy"
    RETRY_POLICIES ||--o{ JOBS : "applied to"
    JOBS ||--o{ JOB_EXECUTIONS : "attempt history"
    JOBS ||--o{ JOB_LOGS : "log lines"
    JOBS ||--o| DEAD_LETTER_JOBS : "moved to on exhaustion"
    JOBS |o--o{ JOBS : "parent (batch/workflow)"
    WORKERS ||--o{ JOB_EXECUTIONS : executes
    WORKERS ||--o{ WORKER_HEARTBEATS : reports
    WORKERS ||--o{ JOBS : "currently claims"

    ORGANIZATIONS {
        uuid id PK
        text name
    }
    USERS {
        uuid id PK
        uuid org_id FK
        text email UK
        text password_hash
        text role
    }
    API_KEYS {
        uuid id PK
        uuid org_id FK
        text key_hash UK
        text label
        timestamptz revoked_at
    }
    PROJECTS {
        uuid id PK
        uuid org_id FK
        text name
        text slug UK
    }
    RETRY_POLICIES {
        uuid id PK
        uuid project_id FK
        text strategy
        int max_attempts
        bigint base_delay_ms
        numeric multiplier
        bigint max_delay_ms
        bool jitter
    }
    QUEUES {
        uuid id PK
        uuid project_id FK
        text name
        int priority
        int concurrency_limit
        uuid default_retry_policy_id FK
        bool is_paused
        int rate_limit_per_sec
    }
    QUEUE_STATS {
        uuid queue_id PK_FK
        bigint queued_count
        bigint running_count
        bigint completed_count
        bigint failed_count
        bigint dead_letter_count
    }
    WORKERS {
        uuid id PK
        uuid project_id FK
        text hostname
        int pid
        text status
        int max_concurrency
        timestamptz last_seen_at
    }
    WORKER_HEARTBEATS {
        bigserial id PK
        uuid worker_id FK
        int active_jobs
        numeric cpu_pct
        int mem_mb
        timestamptz created_at
    }
    JOBS {
        uuid id PK
        uuid project_id FK
        uuid queue_id FK
        uuid parent_job_id FK
        text idempotency_key
        text job_type
        jsonb payload
        int priority
        text status
        int attempt
        int max_attempts
        uuid retry_policy_id FK
        timestamptz scheduled_for
        text cron_expr
        uuid claimed_by FK
        jsonb result
        text last_error
    }
    SCHEDULED_JOBS {
        uuid id PK
        uuid project_id FK
        uuid queue_id FK
        text name
        text job_type
        jsonb payload_template
        text cron_expr
        timestamptz next_run_at
        bool is_active
    }
    JOB_EXECUTIONS {
        uuid id PK
        uuid job_id FK
        int attempt_number
        uuid worker_id FK
        text status
        timestamptz started_at
        timestamptz finished_at
        bigint duration_ms
        text error_message
    }
    JOB_LOGS {
        bigserial id PK
        uuid job_id FK
        uuid execution_id FK
        text level
        text message
    }
    DEAD_LETTER_JOBS {
        uuid id PK
        uuid job_id FK
        uuid project_id FK
        uuid queue_id FK
        text final_error
        int total_attempts
        jsonb payload_snapshot
        timestamptz reprocessed_at
    }
```

## Key design choices

**Primary keys.** UUIDs (`gen_random_uuid()`) everywhere except
high-write, append-only log-style tables (`job_logs`, `worker_heartbeats`)
which use `BIGSERIAL`. Rationale: UUIDs let any component (API replica,
worker, dashboard) generate/reference IDs without a round-trip, and avoid
leaking row counts. `BIGSERIAL` is used only where rows are pure
timestamped log lines with no external references created before insert —
there sequential integers are cheaper to index and we don't need
collision-resistance.

**Foreign keys & cascade behavior.**
- `organizations → users/projects`: `ON DELETE CASCADE`. Deleting a tenant
  should not leave orphaned rows.
- `projects → queues/jobs/workers`: `ON DELETE CASCADE`. A project is the
  natural unit of deletion; nothing should outlive its project.
- `queues → jobs/scheduled_jobs`: `ON DELETE CASCADE`. The API layer adds
  an application-level guard on top of this (`design-decisions.md` §10) —
  the cascade itself has no built-in confirmation step, so deleting a
  queue directly at the SQL level bypasses that guard entirely.
- `jobs → job_executions/job_logs`: `ON DELETE CASCADE`. Execution history
  has no meaning without the job it belongs to.
- `workers → jobs.claimed_by`: `ON DELETE SET NULL`. A worker being
  deregistered shouldn't delete job history — the reaper already handles
  reclaiming its in-flight jobs before that point.
- `jobs.retry_policy_id → retry_policies`: `ON DELETE SET NULL`. Deleting
  a retry policy shouldn't cascade-delete every job that referenced it;
  it should fall back to the queue's default.

**Normalization.** The schema is in 3NF. `queue_stats` was designed as a
denormalized rolling-counter table but is **not currently populated** past
its zero-initialization at queue creation — see `design-decisions.md` §9
for how this was discovered and why counts are computed live via `GROUP BY`
over `jobs` instead. The table remains in the schema as a placeholder for a
future incremental-counter optimization if `jobs` grows large enough that a
live aggregate becomes a bottleneck.

**Why one `jobs` table for every job kind** (immediate/delayed/scheduled/
recurring/batch) instead of five tables: they share ~95% of their columns
and, more importantly, share every downstream system — claiming,
execution history, retries, DLQ, dashboard queries. `scheduled_for`
already expresses "not runnable before this time," which covers immediate
(now), delayed (future), and retry-backoff (future) uniformly. Recurring
jobs are the one kind that needs a persistent *template*, hence the
separate `scheduled_jobs` table — but each firing still becomes an
ordinary row in `jobs`. Batch jobs are just N inserts into `jobs` sharing
`job_type`; `parent_job_id` is reserved for future workflow-dependency
support (bonus) without a schema change.

**Indexing strategy.** Every index maps to a specific query in the code:
- `idx_jobs_claim_path` — a partial index (`WHERE status IN ('queued',
  'scheduled')`) matching the exact `WHERE`/`ORDER BY` of the claim query.
  Partial because the vast majority of a mature job table is
  completed/failed history that the claim path never touches — indexing
  it would be pure overhead.
- `idx_jobs_running_started` — supports the reaper's "find jobs running
  too long" scan without a sequential scan over the whole table.
- `idx_jobs_queue_status` — supports the live stats `GROUP BY` (see
  `design-decisions.md` §9) as well as any per-queue job listing, without
  a full-table scan.
- `uq_jobs_idempotency` — a partial unique index (`WHERE idempotency_key
  IS NOT NULL`) gives idempotent job creation to callers who opt in,
  without forcing every job to carry a key.
- `idx_heartbeats_worker_time` (DESC) — supports "most recent heartbeat
  for worker X" as an index-only lookup rather than a sort.

**Performance considerations at scale.** `job_logs` and
`worker_heartbeats` are the two tables with unbounded write growth
independent of active job count; in production these would be
range-partitioned by `created_at` (e.g. monthly) with an automated drop/
archive policy, which the append-only, foreign-key-only-inward design
here supports without touching any other table.
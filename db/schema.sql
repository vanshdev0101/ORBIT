-- =====================================================================
-- Distributed Job Scheduler — Core Schema (PostgreSQL 15+)
-- =====================================================================
-- Design principles:
--   1. Every hot-path query (claiming a job, listing jobs, heartbeats)
--      is backed by a purpose-built index.
--   2. Job claiming uses SELECT ... FOR UPDATE SKIP LOCKED so multiple
--      worker processes never claim the same row (see worker/src/claim.ts).
--   3. Immutable history (job_executions, job_logs, worker_heartbeats,
--      dead_letter_jobs) is append-only — never UPDATEd — so it can be
--      partitioned/archived independently of live "jobs" table growth.
--   4. jobs.status is the single source of truth for scheduling logic;
--      everything else (executions, logs) is derived detail hanging off it.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- for gen_random_uuid()

-- ---------------------------------------------------------------------
-- Users / Orgs / Projects  (multi-tenant hierarchy)
-- ---------------------------------------------------------------------

CREATE TABLE organizations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'member'
                  CHECK (role IN ('owner', 'admin', 'member', 'viewer')), -- RBAC (bonus)
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_users_org ON users(org_id);

CREATE TABLE api_keys ( -- for worker/service auth, separate from user JWTs
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    key_hash      TEXT NOT NULL UNIQUE,
    label         TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at    TIMESTAMPTZ
);

CREATE TABLE projects (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    slug          TEXT NOT NULL,
    created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (org_id, slug)
);
CREATE INDEX idx_projects_org ON projects(org_id);

-- ---------------------------------------------------------------------
-- Queues + Retry Policies
-- ---------------------------------------------------------------------

CREATE TABLE retry_policies (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name             TEXT NOT NULL,
    strategy         TEXT NOT NULL CHECK (strategy IN ('fixed', 'linear', 'exponential')),
    max_attempts     INT  NOT NULL DEFAULT 3 CHECK (max_attempts >= 0),
    base_delay_ms    BIGINT NOT NULL DEFAULT 1000,      -- fixed delay, or base for linear/exp
    multiplier       NUMERIC(6,2) NOT NULL DEFAULT 2.0, -- used by exponential
    max_delay_ms     BIGINT NOT NULL DEFAULT 3600000,   -- cap so exponential doesn't run away
    jitter           BOOLEAN NOT NULL DEFAULT true,      -- +/-20% jitter to avoid thundering herd
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_retry_policies_project ON retry_policies(project_id);

CREATE TABLE queues (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id        UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    priority          INT NOT NULL DEFAULT 0,             -- higher = served first
    concurrency_limit INT NOT NULL DEFAULT 5 CHECK (concurrency_limit > 0),
    default_retry_policy_id UUID REFERENCES retry_policies(id) ON DELETE SET NULL,
    is_paused         BOOLEAN NOT NULL DEFAULT false,
    rate_limit_per_sec INT,                                -- bonus: token-bucket rate limiting
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, name)
);
CREATE INDEX idx_queues_project ON queues(project_id);

-- Denormalized rolling counters, refreshed by a periodic job + trigger-free
-- update from the API layer (kept out of the hot claim path deliberately).
CREATE TABLE queue_stats (
    queue_id          UUID PRIMARY KEY REFERENCES queues(id) ON DELETE CASCADE,
    queued_count      BIGINT NOT NULL DEFAULT 0,
    running_count     BIGINT NOT NULL DEFAULT 0,
    completed_count   BIGINT NOT NULL DEFAULT 0,
    failed_count      BIGINT NOT NULL DEFAULT 0,
    dead_letter_count BIGINT NOT NULL DEFAULT 0,
    avg_duration_ms   BIGINT,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Workers + Heartbeats
-- ---------------------------------------------------------------------

CREATE TABLE workers (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id     UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    hostname       TEXT NOT NULL,
    pid            INT,
    version        TEXT,
    status         TEXT NOT NULL DEFAULT 'online'
                   CHECK (status IN ('online', 'draining', 'offline')),
    max_concurrency INT NOT NULL DEFAULT 10,
    started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_workers_project_status ON workers(project_id, status);

-- Append-only. High write volume — candidate for time-based partitioning
-- and a retention job (e.g. keep 7 days) in a real deployment.
CREATE TABLE worker_heartbeats (
    id             BIGSERIAL PRIMARY KEY,
    worker_id      UUID NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
    active_jobs    INT NOT NULL DEFAULT 0,
    cpu_pct        NUMERIC(5,2),
    mem_mb         INT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_heartbeats_worker_time ON worker_heartbeats(worker_id, created_at DESC);

-- ---------------------------------------------------------------------
-- Jobs — the core entity
-- ---------------------------------------------------------------------
-- Lifecycle: queued -> scheduled (optional) -> claimed -> running ->
--            completed | failed -> (retry -> queued) | dead_letter
-- "scheduled_for" drives delayed/scheduled jobs; "cron_expr" + a separate
-- scheduled_jobs table drive recurring jobs (each firing spawns a normal
-- job row so all execution history/metrics stay uniform).

CREATE TABLE jobs (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id        UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    queue_id          UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
    parent_job_id     UUID REFERENCES jobs(id) ON DELETE SET NULL, -- batch/workflow deps (bonus)
    idempotency_key   TEXT,               -- caller-supplied; enforced unique per queue
    job_type          TEXT NOT NULL,       -- maps to a registered handler name
    payload           JSONB NOT NULL DEFAULT '{}',
    priority          INT NOT NULL DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued','scheduled','claimed','running',
                                         'completed','failed','dead_letter','cancelled')),
    attempt           INT NOT NULL DEFAULT 0,
    max_attempts      INT NOT NULL DEFAULT 3,
    retry_policy_id   UUID REFERENCES retry_policies(id) ON DELETE SET NULL,
    scheduled_for      TIMESTAMPTZ NOT NULL DEFAULT now(), -- "not before" — used for delayed jobs & backoff
    cron_expr         TEXT,               -- set only for the template row of a recurring job
    timezone          TEXT DEFAULT 'UTC',
    claimed_by        UUID REFERENCES workers(id) ON DELETE SET NULL,
    claimed_at        TIMESTAMPTZ,
    started_at        TIMESTAMPTZ,
    finished_at        TIMESTAMPTZ,
    timeout_ms        BIGINT NOT NULL DEFAULT 300000,
    result            JSONB,
    last_error        TEXT,
    created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One partial-unique index gives us idempotent job creation per queue
-- without penalizing jobs that don't supply a key.
CREATE UNIQUE INDEX uq_jobs_idempotency
    ON jobs(queue_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- THE hot-path index: this is exactly what the claim query filters/orders by.
-- (queue_id, status, scheduled_for) lets Postgres seek directly to the next
-- claimable row per queue without a sort.
CREATE INDEX idx_jobs_claim_path
    ON jobs(queue_id, status, priority DESC, scheduled_for)
    WHERE status IN ('queued', 'scheduled');

CREATE INDEX idx_jobs_project_status ON jobs(project_id, status);
CREATE INDEX idx_jobs_queue_status ON jobs(queue_id, status);
CREATE INDEX idx_jobs_parent ON jobs(parent_job_id) WHERE parent_job_id IS NOT NULL;
CREATE INDEX idx_jobs_claimed_by ON jobs(claimed_by) WHERE claimed_by IS NOT NULL;
-- Covers "find running jobs whose worker went silent" (stale-claim reaper).
CREATE INDEX idx_jobs_running_started ON jobs(status, started_at) WHERE status = 'running';

-- ---------------------------------------------------------------------
-- Recurring jobs — template + fire history
-- ---------------------------------------------------------------------

CREATE TABLE scheduled_jobs ( -- the recurring "template"; each fire creates a row in `jobs`
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id     UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    queue_id       UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    job_type       TEXT NOT NULL,
    payload_template JSONB NOT NULL DEFAULT '{}',
    cron_expr      TEXT NOT NULL,
    timezone       TEXT NOT NULL DEFAULT 'UTC',
    is_active      BOOLEAN NOT NULL DEFAULT true,
    next_run_at    TIMESTAMPTZ NOT NULL,
    last_run_at    TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The cron dispatcher scans "is_active AND next_run_at <= now()" every tick.
CREATE INDEX idx_scheduled_jobs_due ON scheduled_jobs(next_run_at) WHERE is_active;

-- ---------------------------------------------------------------------
-- Execution history, logs, DLQ — append-only detail tables
-- ---------------------------------------------------------------------

-- One row per *attempt*. jobs.attempt is the counter; this is the ledger.
CREATE TABLE job_executions (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id         UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    attempt_number INT NOT NULL,
    worker_id      UUID REFERENCES workers(id) ON DELETE SET NULL,
    status         TEXT NOT NULL CHECK (status IN ('running','completed','failed','timed_out')),
    started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at    TIMESTAMPTZ,
    duration_ms    BIGINT,
    error_message  TEXT,
    error_stack    TEXT,
    UNIQUE (job_id, attempt_number)
);
CREATE INDEX idx_executions_job ON job_executions(job_id);
CREATE INDEX idx_executions_worker ON job_executions(worker_id);

CREATE TABLE job_logs (
    id             BIGSERIAL PRIMARY KEY,
    job_id         UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    execution_id   UUID REFERENCES job_executions(id) ON DELETE CASCADE,
    level          TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('debug','info','warn','error')),
    message        TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_job_logs_job_time ON job_logs(job_id, created_at);

CREATE TABLE dead_letter_jobs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id         UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    project_id     UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    queue_id       UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
    final_error    TEXT,
    total_attempts INT NOT NULL,
    payload_snapshot JSONB NOT NULL,
    moved_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    reprocessed_at TIMESTAMPTZ,      -- set when an operator retries it from the dashboard
    reprocessed_job_id UUID REFERENCES jobs(id) ON DELETE SET NULL
);
CREATE INDEX idx_dlq_queue ON dead_letter_jobs(queue_id);
CREATE INDEX idx_dlq_project ON dead_letter_jobs(project_id);

-- ---------------------------------------------------------------------
-- Distributed lock table (bonus: simple advisory-lock-backed mutex API,
-- used e.g. to ensure only one dispatcher instance ticks the cron table).
-- ---------------------------------------------------------------------

CREATE TABLE distributed_locks (
    lock_key    TEXT PRIMARY KEY,
    holder      TEXT NOT NULL,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL
);

-- ---------------------------------------------------------------------
-- updated_at maintenance trigger (applied to mutable tables only)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_jobs_updated_at BEFORE UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_queues_updated_at BEFORE UPDATE ON queues
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

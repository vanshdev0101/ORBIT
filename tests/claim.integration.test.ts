/**
 * Integration test for the atomic claim path. Requires a real Postgres
 * instance with the schema loaded (set TEST_DATABASE_URL). This is the
 * single most important correctness property in the whole system: no
 * two workers may ever claim the same job.
 *
 * Run:
 *   createdb scheduler_test
 *   psql scheduler_test < db/schema.sql
 *   TEST_DATABASE_URL=postgres://localhost/scheduler_test npm test -- claim.integration
 */
import { Pool } from "pg";
import { claimJobsForQueue } from "../backend/src/lib/claim";

const RUN = !!process.env.TEST_DATABASE_URL;
const describeIfDb = RUN ? describe : describe.skip;

describeIfDb("claimJobsForQueue - concurrency safety", () => {
  let pool: Pool;
  let orgId: string, projectId: string, queueId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    const org = await pool.query(`INSERT INTO organizations (name) VALUES ('t') RETURNING id`);
    orgId = org.rows[0].id;
    const proj = await pool.query(
      `INSERT INTO projects (org_id, name, slug) VALUES ($1,'p','p') RETURNING id`,
      [orgId]
    );
    projectId = proj.rows[0].id;
    const queue = await pool.query(
      `INSERT INTO queues (project_id, name, concurrency_limit) VALUES ($1,'q',100) RETURNING id`,
      [projectId]
    );
    queueId = queue.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  test("100 jobs claimed by 10 concurrent 'workers' are each claimed exactly once", async () => {
    const JOB_COUNT = 100;
    const values = Array.from({ length: JOB_COUNT })
      .map((_, i) => `('${projectId}', '${queueId}', 'test.job', '{}', 'queued')`)
      .join(",");
    await pool.query(
      `INSERT INTO jobs (project_id, queue_id, job_type, payload, status) VALUES ${values}`
    );

    // Simulate 10 worker processes hammering the claim endpoint at once.
    const workerCount = 10;
    const claimsPerWorker = await Promise.all(
      Array.from({ length: workerCount }).map((_, i) =>
        claimJobsForQueue(queueId, `worker-${i}`, JOB_COUNT) // each asks for way more than available
      )
    );

    const allClaimedIds = claimsPerWorker.flat().map((j) => j.id);
    const uniqueIds = new Set(allClaimedIds);

    // The critical assertion: no duplicates across concurrent claimers.
    expect(uniqueIds.size).toBe(allClaimedIds.length);
    // And every job got claimed by exactly one worker (none left behind).
    expect(allClaimedIds.length).toBe(JOB_COUNT);
  });

  test("paused queue yields zero claims", async () => {
    const pausedQueue = await pool.query(
      `INSERT INTO queues (project_id, name, concurrency_limit, is_paused)
       VALUES ($1, 'paused-q', 10, true) RETURNING id`,
      [projectId]
    );
    await pool.query(
      `INSERT INTO jobs (project_id, queue_id, job_type, payload, status)
       VALUES ($1, $2, 'test.job', '{}', 'queued')`,
      [projectId, pausedQueue.rows[0].id]
    );
    const claimed = await claimJobsForQueue(pausedQueue.rows[0].id, "worker-x", 10);
    expect(claimed).toHaveLength(0);
  });

  test("respects concurrency_limit as a backpressure cap", async () => {
    const limited = await pool.query(
      `INSERT INTO queues (project_id, name, concurrency_limit) VALUES ($1,'limited',3) RETURNING id`,
      [projectId]
    );
    const lqId = limited.rows[0].id;
    const values = Array.from({ length: 10 })
      .map(() => `('${projectId}', '${lqId}', 'test.job', '{}', 'queued')`)
      .join(",");
    await pool.query(`INSERT INTO jobs (project_id, queue_id, job_type, payload, status) VALUES ${values}`);

    const claimed = await claimJobsForQueue(lqId, "worker-y", 10);
    expect(claimed.length).toBe(3);
  });
});

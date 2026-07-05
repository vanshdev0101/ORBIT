/**
 * Documents and verifies the allowed status transitions for a job.
 * Kept as a plain data-driven test (no DB) so it runs everywhere and
 * acts as executable documentation of the state machine described in
 * docs/architecture.md.
 */
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  queued: ["scheduled", "claimed", "cancelled"],
  scheduled: ["queued", "cancelled"],
  claimed: ["running"],
  running: ["completed", "queued", "dead_letter"], // queued = retry path
  completed: [],
  failed: [],
  dead_letter: ["queued"], // manual requeue from DLQ
  cancelled: [],
};

function isValidTransition(from: string, to: string): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

describe("job lifecycle state machine", () => {
  test("queued job can be claimed", () => {
    expect(isValidTransition("queued", "claimed")).toBe(true);
  });

  test("claimed job can only move to running", () => {
    expect(isValidTransition("claimed", "running")).toBe(true);
    expect(isValidTransition("claimed", "completed")).toBe(false);
  });

  test("running job can complete, retry (queued), or dead-letter", () => {
    expect(isValidTransition("running", "completed")).toBe(true);
    expect(isValidTransition("running", "queued")).toBe(true);
    expect(isValidTransition("running", "dead_letter")).toBe(true);
  });

  test("terminal states have no outgoing transitions except DLQ requeue", () => {
    expect(ALLOWED_TRANSITIONS["completed"]).toHaveLength(0);
    expect(ALLOWED_TRANSITIONS["cancelled"]).toHaveLength(0);
    expect(isValidTransition("dead_letter", "queued")).toBe(true);
  });

  test("a job cannot jump straight from queued to completed", () => {
    expect(isValidTransition("queued", "completed")).toBe(false);
  });

  test("a completed job cannot be reopened", () => {
    expect(isValidTransition("completed", "queued")).toBe(false);
  });
});

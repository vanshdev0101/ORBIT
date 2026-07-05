import { computeBackoffMs, shouldRetry, RetryPolicy } from "../backend/src/lib/retryPolicy";

describe("computeBackoffMs", () => {
  const base: RetryPolicy = {
    strategy: "fixed",
    max_attempts: 5,
    base_delay_ms: 1000,
    multiplier: 2,
    max_delay_ms: 60000,
    jitter: false,
  };

  test("fixed strategy returns constant delay regardless of attempt", () => {
    expect(computeBackoffMs(base, 1)).toBe(1000);
    expect(computeBackoffMs(base, 4)).toBe(1000);
  });

  test("linear strategy scales delay by attempt number", () => {
    const policy = { ...base, strategy: "linear" as const };
    expect(computeBackoffMs(policy, 1)).toBe(1000);
    expect(computeBackoffMs(policy, 3)).toBe(3000);
  });

  test("exponential strategy multiplies delay by multiplier^(attempt-1)", () => {
    const policy = { ...base, strategy: "exponential" as const, base_delay_ms: 1000, multiplier: 2 };
    expect(computeBackoffMs(policy, 1)).toBe(1000); // 1000 * 2^0
    expect(computeBackoffMs(policy, 2)).toBe(2000); // 1000 * 2^1
    expect(computeBackoffMs(policy, 4)).toBe(8000); // 1000 * 2^3
  });

  test("exponential strategy is capped at max_delay_ms", () => {
    const policy = { ...base, strategy: "exponential" as const, base_delay_ms: 1000, multiplier: 10, max_delay_ms: 5000 };
    expect(computeBackoffMs(policy, 5)).toBe(5000); // would be 1000*10^4 uncapped
  });

  test("jitter keeps delay within +/-20% of base value", () => {
    const policy = { ...base, jitter: true };
    for (let i = 0; i < 50; i++) {
      const delay = computeBackoffMs(policy, 1);
      expect(delay).toBeGreaterThanOrEqual(800);
      expect(delay).toBeLessThanOrEqual(1200);
    }
  });

  test("delay is never negative", () => {
    const policy = { ...base, base_delay_ms: 0 };
    expect(computeBackoffMs(policy, 1)).toBeGreaterThanOrEqual(0);
  });
});

describe("shouldRetry", () => {
  const policy: RetryPolicy = {
    strategy: "fixed",
    max_attempts: 3,
    base_delay_ms: 1000,
    multiplier: 2,
    max_delay_ms: 60000,
    jitter: false,
  };

  test("returns true when attempts remain", () => {
    expect(shouldRetry(policy, 1)).toBe(true);
    expect(shouldRetry(policy, 2)).toBe(true);
  });

  test("returns false once max_attempts is reached", () => {
    expect(shouldRetry(policy, 3)).toBe(false);
    expect(shouldRetry(policy, 4)).toBe(false);
  });

  test("max_attempts of 0 never retries", () => {
    expect(shouldRetry({ ...policy, max_attempts: 0 }, 1)).toBe(false);
  });
});

export type RetryStrategy = "fixed" | "linear" | "exponential";

export interface RetryPolicy {
  strategy: RetryStrategy;
  max_attempts: number;
  base_delay_ms: number;
  multiplier: number;
  max_delay_ms: number;
  jitter: boolean;
}

/**
 * Computes the delay before the NEXT attempt, given the attempt number
 * that just failed (1-indexed: the first attempt is attempt 1).
 *
 *   fixed:       delay = base
 *   linear:       delay = base * attempt
 *   exponential:  delay = base * multiplier^(attempt-1)
 *
 * A capped +/-20% jitter is applied when enabled, to avoid many jobs
 * that failed at the same instant (e.g. a downstream outage) all
 * retrying in lockstep and re-triggering the same overload.
 */
export function computeBackoffMs(policy: RetryPolicy, failedAttempt: number): number {
  let delay: number;

  switch (policy.strategy) {
    case "fixed":
      delay = policy.base_delay_ms;
      break;
    case "linear":
      delay = policy.base_delay_ms * failedAttempt;
      break;
    case "exponential":
      delay = policy.base_delay_ms * Math.pow(policy.multiplier, failedAttempt - 1);
      break;
    default:
      throw new Error(`Unknown retry strategy: ${policy.strategy}`);
  }

  delay = Math.min(delay, policy.max_delay_ms);

  if (policy.jitter) {
    const jitterFactor = 0.8 + Math.random() * 0.4; // 0.8x - 1.2x
    delay = Math.round(delay * jitterFactor);
  }

  return Math.max(delay, 0);
}

export function shouldRetry(policy: RetryPolicy, attemptJustFailed: number): boolean {
  return attemptJustFailed < policy.max_attempts;
}

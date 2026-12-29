import { isThrottlingError } from "@distilled.cloud/core/category";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

/** Most retries after the first attempt. */
const MAX_RETRIES = 20;
const BASE_MS = 250;
/** Backoff cap for other transient failures (server errors, transport). */
const CAP_MS = 5_000;
/**
 * Throttling waits. The Management API limits a whole tenant with one token
 * bucket (429 "Global limit has been reached", `Retry-After: 1`): a burst of
 * 10 requests refilled at 2 a second on a free or trial tenant, 50 at 15 a
 * second on paid plans. Several deploys against one tenant (a test run,
 * parallel stacks) drain it together. The bucket refills within a second, so
 * a throttled call waits 1 to 3 seconds (never less than `Retry-After`), with
 * jitter so waiting calls don't retry in step; 20 retries give up after
 * about a minute.
 */
const THROTTLE_FLOOR_MS = 1_000;
const THROTTLE_CAP_MS = 3_000;
const JITTER_MS = 1_000;

/**
 * The longest `Retry-After` a deploy waits out. Some endpoints have a daily
 * quota (5 connection keys a day, `Retry-After` of about a day): waiting that
 * out would hang the deploy, so a longer hint fails the call instead.
 */
const MAX_RETRY_AFTER_MS = 60_000;

/** The server's `Retry-After` on a throttling error, in milliseconds (0 when none). */
const retryAfterMs = (error: unknown): number => {
  if (!isThrottlingError(error)) return 0;
  const hint = (error as { retryAfter?: unknown } | null | undefined)?.retryAfter;
  return Duration.isDuration(hint) ? Duration.toMillis(hint) : 0;
};

const delayAfter = (error: unknown, backoffMs: number): number => {
  const jitter = Math.random() * JITTER_MS;
  if (isThrottlingError(error)) {
    const hinted = retryAfterMs(error);
    // The cap bounds our own backoff, never the server's Retry-After.
    return Math.max(Math.min(backoffMs, THROTTLE_CAP_MS), hinted, THROTTLE_FLOOR_MS) + jitter;
  }
  return Math.min(backoffMs, CAP_MS) + jitter;
};

/**
 * Alchemy's deploy retry policy for Auth0: what {@link DeployRetry.policy}
 * retries, with throttling waits long enough to outlast a tenant-wide rate
 * limit that other deploys share, and never longer than a minute.
 */
export const policy: DeployRetry.Factory = (lastError) => ({
  while: (error) => DeployRetry.isTransient(error) && retryAfterMs(error) <= MAX_RETRY_AFTER_MS,
  schedule: Schedule.max([
    Schedule.exponential(Duration.millis(BASE_MS), 2).pipe(
      Schedule.modifyDelay(({ duration }) =>
        lastError.pipe(
          Ref.get,
          Effect.map((error) => delayAfter(error, Duration.toMillis(duration))),
        ),
      ),
    ),
    Schedule.recurs(MAX_RETRIES),
  ]),
});

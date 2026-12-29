import { isThrottlingError } from "@distilled.cloud/core/category";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

/** Most retries after the first attempt. */
const MAX_RETRIES = 16;
const BASE_MS = 250;
/** Backoff cap for other transient failures (server errors, transport). */
const CAP_MS = 5_000;
/**
 * Throttling waits. ARM and its resource providers throttle per subscription
 * over a five-minute window (Microsoft.Storage reports
 * `Read_ObservationWindow_00:05:00`; Microsoft.Web answers 429 "Endpoint is
 * currently throttled" for serverfarm PUTs), so a throttled call waits 15 to
 * 60 seconds between attempts: up to about ten minutes in all.
 */
const THROTTLE_FLOOR_MS = 15_000;
const THROTTLE_CAP_MS = 60_000;
const JITTER_MS = 1_000;

const delayAfter = (error: unknown, backoffMs: number): number => {
  const jitter = Math.random() * JITTER_MS;
  if (isThrottlingError(error)) {
    const hint = (error as { retryAfter?: unknown } | null | undefined)?.retryAfter;
    const hinted = Duration.isDuration(hint) ? Duration.toMillis(hint) : 0;
    return Math.min(Math.max(backoffMs, hinted, THROTTLE_FLOOR_MS), THROTTLE_CAP_MS) + jitter;
  }
  return Math.min(backoffMs, CAP_MS) + jitter;
};

/**
 * Alchemy's deploy retry policy for Azure: what
 * {@link DeployRetry.policy} retries, with throttling waits long enough to
 * outlast Azure's five-minute throttling windows.
 */
export const policy: DeployRetry.Factory = (lastError) => ({
  while: DeployRetry.isTransient,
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

import * as Remote from "@distilled.cloud/nanocode";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { Retry } from "nanocode-ts/client";

/** Retries after the first attempt, for a turn the runtime defers and for a runner call. */
export const retries = 8;

/** The SDK client's jittered exponential backoff, in milliseconds, for retry `attempt` (from 1). */
export const backoff = (attempt: number) =>
  Retry.backoff(attempt, { firstMs: 500, maxMs: 8000, longestRetryAfter: 30 });

/** `retries` recurrences spaced by `backoff`. */
export const schedule = Schedule.recurs(retries).pipe(
  Schedule.modifyDelay(({ attempt }) => Effect.succeed(backoff(attempt))),
);

/** The runner answers these when it is busy or its session lease moved: resend the same request. */
export const transient = (error: unknown) =>
  error instanceof Remote.ServiceUnavailable || error instanceof Remote.RunnerLeaseMoved;

/** Resend a runner call while it fails with a transient answer. */
export const retryTransient = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.retry(call, { schedule, while: transient });

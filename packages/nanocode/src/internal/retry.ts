import * as Remote from "@distilled.cloud/nanocode";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Retry } from "nanocode-ts/client";

/** Retries after the first attempt, for a turn the runtime defers and for a runner call. */
export const retries = 8;

const limits = { firstMs: 500, maxMs: 8000, longestRetryAfter: 30 };

/**
 * The SDK client's jittered exponential backoff, in milliseconds, for retry
 * `attempt` (from 1), never shorter than the runner's `retry-after` seconds.
 */
export const backoff = (attempt: number, retryAfter?: number) =>
  Retry.backoff(attempt, { ...limits, retryAfter });

type Transient = Remote.ServiceUnavailable | Remote.RunnerLeaseMoved;

/** The runner answers these when it is busy or its session lease moved: resend the same request. */
export const transient = (error: unknown): error is Transient =>
  error instanceof Remote.ServiceUnavailable || error instanceof Remote.RunnerLeaseMoved;

const retryAfter = (error: Transient) => Retry.after(error.headers?.["retry-after"] ?? null);

/** Like the SDK client, give up when the runner asks for a longer wait than the SDK makes. */
const resendable = (error: unknown) =>
  transient(error) && (retryAfter(error) ?? 0) <= limits.longestRetryAfter;

/** All waits of one call together, however long each `retry-after` is. */
const budgetMs = 60_000;

/** Up to `retries` recurrences spaced by `backoff`, each at least the failure's `retry-after`. */
export const schedule = Schedule.recurs(retries).pipe(
  Schedule.modifyDelay(({ attempt, input }: Schedule.Metadata<number, unknown>) =>
    Effect.succeed(backoff(attempt, transient(input) ? retryAfter(input) : undefined)),
  ),
  Schedule.while(({ elapsed, duration }) => elapsed + Duration.toMillis(duration) <= budgetMs),
);

/** Resend a runner call while it fails with a transient answer. */
export const retryTransient = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.retry(call, { schedule, while: resendable });

/** Reopen a runner stream that fails with a transient answer before its first element. */
export const retryStart = <A, E, R>(stream: Stream.Stream<A, E, R>) =>
  Stream.suspend(() => {
    let started = false;
    return stream.pipe(
      Stream.tap(() => Effect.sync(() => void (started = true))),
      Stream.retry(schedule.pipe(Schedule.while(({ input }) => !started && resendable(input)))),
    );
  });

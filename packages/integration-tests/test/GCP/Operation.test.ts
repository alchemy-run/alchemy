import {
  isTransientOperationFailure,
  OperationFailed,
  retryTransientOperation,
} from "@alchemy.run/gcp/Operation";
import { describe, expect, it } from "@alchemy.run/test";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

class Rejected extends Data.TaggedError("Rejected")<{}> {}

const failed = (code: number | undefined) =>
  new OperationFailed({
    operation: "operations/op-1",
    code,
    reason: undefined,
    message: "The service has encountered an internal error. Please try again later",
  });

/** An attempt that fails with each of `errors` in turn, then succeeds. */
const attempts = Effect.fn(function* (errors: ReadonlyArray<OperationFailed | Rejected>) {
  const count = yield* Ref.make(0);
  const attempt = Ref.getAndUpdate(count, (n) => n + 1).pipe(
    Effect.flatMap((n) => (n < errors.length ? Effect.fail(errors[n]!) : Effect.succeed("done"))),
  );
  return { attempt, count: Ref.get(count) };
});

const runOnTestClock = Effect.fn(function* <A, E>(effect: Effect.Effect<A, E>) {
  const fiber = yield* Effect.forkChild(Effect.result(effect));
  yield* TestClock.adjust("10 minutes");
  return yield* Fiber.join(fiber);
});

describe("retryTransientOperation", { tags: ["unit", "provider:gcp", "local"] }, () => {
  it.effect("retries only codes whose HTTP status is retryable, and ABORTED", () =>
    Effect.sync(() => {
      // DEADLINE_EXCEEDED (504), RESOURCE_EXHAUSTED (429), ABORTED,
      // INTERNAL (500), UNAVAILABLE (503).
      for (const code of [4, 8, 10, 13, 14]) {
        expect(isTransientOperationFailure(failed(code))).toBe(true);
      }
      // INVALID_ARGUMENT, NOT_FOUND, ALREADY_EXISTS, PERMISSION_DENIED,
      // FAILED_PRECONDITION, UNIMPLEMENTED, UNAUTHENTICATED, and no code.
      for (const code of [3, 5, 6, 7, 9, 12, 16, undefined]) {
        expect(isTransientOperationFailure(failed(code))).toBe(false);
      }
      expect(isTransientOperationFailure(new Rejected())).toBe(false);
      // The marks stay out of the error's own fields.
      expect(Object.keys(failed(13)).some((key) => key.startsWith("@distilled.cloud"))).toBe(false);
    }),
  );

  it.effect("re-runs after an INTERNAL operation failure", () =>
    Effect.gen(function* () {
      const { attempt, count } = yield* attempts([failed(13), failed(14)]);
      const result = yield* runOnTestClock(
        retryTransientOperation(attempt, "GCP.Run.Job reconcile"),
      );
      expect(result._tag).toBe("Success");
      expect(yield* count).toBe(3);
    }),
  );

  it.effect("gives up after 3 retries", () =>
    Effect.gen(function* () {
      const { attempt, count } = yield* attempts([
        failed(13),
        failed(13),
        failed(13),
        failed(13),
        failed(13),
      ]);
      const result = yield* runOnTestClock(
        retryTransientOperation(attempt, "GCP.Run.Job reconcile"),
      );
      expect(result._tag).toBe("Failure");
      expect(yield* count).toBe(4);
    }),
  );

  it.effect("never re-runs a client error", () =>
    Effect.gen(function* () {
      const { attempt, count } = yield* attempts([failed(3), failed(7)]);
      const result = yield* runOnTestClock(
        retryTransientOperation(attempt, "GCP.Run.Job reconcile"),
      );
      expect(result._tag).toBe("Failure");
      expect(yield* count).toBe(1);
    }),
  );
});

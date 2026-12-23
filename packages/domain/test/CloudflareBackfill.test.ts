import { askRun, notHosted, startedOf } from "@alchemy.run/domain/Cloudflare/Backfill";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

/** A run's root that answers its calls in turn, the last one from then on. */
const rootOf = (...answers: ReadonlyArray<Effect.Effect<unknown, unknown>>) => {
  const calls = { count: 0 };
  const call = Effect.suspend(() => answers[Math.min(calls.count++, answers.length - 1)]!);
  return { calls, call };
};

it.effect(
  "an object on code without the consumer is asked once: another call would keep it there",
  () =>
    Effect.gen(function* () {
      const { call, calls } = rootOf(
        Effect.fail(new Error("Ledger.DepositsViewRun isn't in the code this runs yet")),
      );
      expect(yield* notHosted(askRun(call))).toBe(true);
      expect(calls.count).toBe(1);
    }),
);

it.effect("a call that fails in transit, or never comes back, is made again", () =>
  Effect.gen(function* () {
    const { call, calls } = rootOf(
      Effect.fail(new Error("internal error")),
      Effect.never,
      Effect.succeed({ status: "started" }),
    );
    const asked = yield* Effect.forkChild(askRun(call));
    yield* TestClock.adjust("20 seconds");
    expect(yield* Fiber.join(asked)).toEqual({ status: "started" });
    expect(calls.count).toBe(3);
  }),
);

it("counts the runs an instance has started from its steps", () => {
  const step = (name: string, success: boolean | null) => ({ name, success, type: "step" });
  expect(startedOf([])).toBe(0);
  expect(
    startedOf([
      step("confirm-0-1", true),
      step("begin-view:Deposits-1", true),
      step("begin-view:Timeline-1", null),
    ]),
  ).toBe(1);
});

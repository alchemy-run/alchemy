import { planEnvSync, resolveEnv } from "@alchemy.run/convex/internal/env";
import { PushOutcomeUnknown } from "@alchemy.run/convex/internal/push";
import { runPush } from "@alchemy.run/convex/internal/runPush";
import { expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";

const tags = ["unit", "provider:convex", "local"];

it.effect(
  "a Layer cannot overwrite an explicit deployment variable",
  () =>
    Effect.gen(function* () {
      const bound = { PREFIX: Redacted.make("captured") };
      const error = yield* resolveEnv({ PREFIX: "explicit" }, bound).pipe(Effect.flip);
      expect(error.path).toBe("env.PREFIX");
      expect(error.message).not.toContain("captured");
      expect(error.message).not.toContain("explicit");
      expect(yield* resolveEnv({ MODE: "prod" }, bound)).toEqual({
        MODE: "prod",
        PREFIX: "captured",
      });
    }),
  { tags },
);

it.effect(
  "planEnvSync writes changes first, removes dropped names after, and can undo the writes",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync(
        { A: "1", B: "old", GONE: "x", HAND: "h" },
        { A: "1", B: "new", C: "3" },
        ["A", "B", "GONE"],
      );
      expect(plan.before).toEqual([
        { name: "B", value: "new" },
        { name: "C", value: "3" },
      ]);
      expect(plan.after).toEqual([{ name: "GONE", value: null }]);
      expect(plan.restore).toEqual([
        { name: "B", value: "old" },
        { name: "C", value: null },
      ]);
      expect(plan.foreign).toEqual([]);
    }),
  { tags },
);

it.effect(
  "planEnvSync names a variable someone else set to another value",
  () =>
    Effect.sync(() => {
      expect(planEnvSync({ HAND: "theirs" }, { HAND: "ours" }, []).foreign).toEqual(["HAND"]);
    }),
  { tags },
);

it.effect(
  "planEnvSync treats the same value set by someone else as no conflict",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({ HAND: "same" }, { HAND: "same" }, []);
      expect(plan.foreign).toEqual([]);
      expect(plan.before).toEqual([]);
    }),
  { tags },
);

it.effect(
  "planEnvSync skips a managed name that is already gone",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({}, {}, ["GONE"]);
      expect(plan.before).toEqual([]);
      expect(plan.after).toEqual([]);
    }),
  { tags },
);

it.effect(
  "planEnvSync treats a value inherited from the project defaults as no conflict",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({ API_URL: "default" }, { API_URL: "mine" }, [], {
        API_URL: "default",
      });
      expect(plan.foreign).toEqual([]);
      expect(plan.before).toEqual([{ name: "API_URL", value: "mine" }]);
    }),
  { tags },
);

it.effect(
  "planEnvSync still names a variable changed away from the project default",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({ API_URL: "edited" }, { API_URL: "mine" }, [], {
        API_URL: "default",
      });
      expect(plan.foreign).toEqual(["API_URL"]);
    }),
  { tags },
);

it.effect(
  "a strategy can push in sequence, but the capability expires on return",
  () =>
    Effect.gen(function* () {
      const calls: boolean[] = [];
      const commit = (first: boolean) =>
        Effect.sync(() => {
          calls.push(first);
        });
      let later: Effect.Effect<void, unknown> = Effect.void;
      yield* runPush("Backend", commit, (push) => {
        later = push;
        return Effect.andThen(push, push);
      });
      expect(yield* Effect.flip(later)).toMatchObject({ _tag: "InvalidConvexProject" });
      expect(calls).toEqual([true, false]);
    }),
  { tags },
);

it.effect(
  "a strategy cannot succeed without a push or push from child fibers",
  () =>
    Effect.gen(function* () {
      const commit = () => Effect.die("Unexpected push");
      expect(yield* Effect.flip(runPush("Backend", commit, () => Effect.void))).toMatchObject({
        _tag: "InvalidConvexProject",
      });
      expect(
        yield* Effect.flip(
          runPush("Backend", commit, (push) =>
            Effect.all([push, push], { concurrency: "unbounded", discard: true }),
          ),
        ),
      ).toMatchObject({ _tag: "InvalidConvexProject" });
    }),
  { tags },
);

it.effect(
  "a failed strategy warns about live changes only after a confirmed push and preserves the error",
  () =>
    Effect.gen(function* () {
      const messages: string[] = [];
      const logger = Logger.make(({ message }) => {
        messages.push(String(message));
      });
      const error = { _tag: "PublishFailed", message: "publish failed" };
      const deploy = (afterPush: boolean) =>
        runPush(
          "Backend",
          () => Effect.void,
          (push) => Effect.andThen(afterPush ? push : Effect.void, Effect.fail(error)),
        ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])), Effect.flip);
      expect(yield* deploy(false)).toBe(error);
      expect(messages).toEqual([]);
      expect(yield* deploy(true)).toBe(error);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Retry the same revision");
    }),
  { tags },
);

it.effect(
  "catching an uncertain commit cannot reissue it or report success",
  () =>
    Effect.gen(function* () {
      for (const failFirst of [true, false]) {
        let calls = 0;
        const unknown = new PushOutcomeUnknown({
          message: "lost reply",
          url: "https://example.convex.cloud",
        });
        const result = yield* Effect.flip(
          runPush(
            "Backend",
            (first) => {
              calls++;
              return first === failFirst ? Effect.fail(unknown) : Effect.void;
            },
            (push) =>
              Effect.gen(function* () {
                if (!failFirst) yield* push;
                yield* Effect.ignore(push);
                yield* Effect.ignore(push);
              }),
          ),
        );
        expect(result).toBe(unknown);
        expect(calls).toBe(failFirst ? 1 : 2);
      }
    }),
  { tags },
);

it.effect(
  "a strategy cannot ignore an invalid concurrent push after a successful push",
  () =>
    Effect.gen(function* () {
      let commits = 0;
      const failure = yield* runPush(
        "Backend",
        () =>
          Effect.sync(() => {
            commits++;
          }),
        (push) =>
          Effect.gen(function* () {
            yield* push;
            yield* Effect.all([push, push], { concurrency: "unbounded", discard: true }).pipe(
              Effect.ignore,
            );
          }),
      ).pipe(Effect.flip);
      expect(commits).toBe(1);
      expect(failure).toMatchObject({ _tag: "InvalidConvexProject" });
    }),
  { tags },
);

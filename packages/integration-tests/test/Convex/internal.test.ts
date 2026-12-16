import { planEnvSync } from "@alchemy.run/convex/internal/env";
import { expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

const tags = ["unit", "provider:convex", "local"];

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

import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import { Dials, DialsApi, Switches, SwitchesApi } from "./fixtures/Dial.model.ts";
import { Ladder, LadderApi } from "./fixtures/Ladder.model.ts";
import { Ropes, RopesApi } from "./fixtures/Rope.model.ts";
import { Tills, TillsApi } from "./fixtures/Till.model.ts";

// A model's invariant that says one thing of each instance of one aggregate
// says what a relation over that aggregate says: it is proved as one, from any
// state the rules allow, and not only checked on the sequences a search runs.

const standing = (model: Model.Any, api: Api.Any, file: string, name: string) =>
  Verify.report(model, {
    source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
    apis: [api],
    depth: 2,
    walks: { count: 0 },
  }).pipe(
    Effect.map((report) => report.rules.find((rule) => rule.name === name)),
    Effect.provide(NodeServices.layer),
  );

it.effect(
  "an invariant every command keeps of each instance is proved",
  () =>
    Effect.gen(function* () {
      // No command writes `broken`: whatever state a switch is in, a flip leaves it unbroken.
      const rule = yield* standing(Switches, SwitchesApi, "Dial", "Switches.NoSwitchBreaks");
      expect(rule).toMatchObject({ standing: "proved", kind: "model invariant" });
    }),
  120_000,
);

it.effect(
  "one a command breaks from a state the rules allow is not proved",
  () =>
    Effect.gen(function* () {
      // A climb from the rung below the top reaches it: two commands do not get there.
      const rule = yield* standing(Ladder, LadderApi, "Ladder", "Ladder.NobodyReachesTheTop");
      expect(rule).toMatchObject({ standing: "checked" });
      expect(rule?.unproved).toBeDefined();
    }),
  120_000,
);

it.effect(
  "one true only of the states sequences reach is checked, not proved",
  () =>
    Effect.gen(function* () {
      // A dial sticks on its fourth turn: a proof starts from any number of turns.
      const rule = yield* standing(Dials, DialsApi, "Dial", "Dials.NoDialSticks");
      expect(rule).toMatchObject({ standing: "checked" });
    }),
  120_000,
);

it.effect(
  "one that reads the events an instance recorded is checked, not proved",
  () =>
    Effect.gen(function* () {
      const rule = yield* standing(Ropes, RopesApi, "Rope", "Ropes.AnEarlySlackIsNeverPulledTaut");
      expect(rule).toMatchObject({ standing: "checked" });
      expect(rule?.unproved).toBeUndefined();
    }),
  120_000,
);

it.effect(
  "one about several instances at once is checked, not proved",
  () =>
    Effect.gen(function* () {
      const rule = yield* standing(Tills, TillsApi, "Till", "Tills.HoldsWhatWasStocked");
      expect(rule).toMatchObject({ standing: "checked" });
      expect(rule?.unproved).toBeUndefined();
    }),
  120_000,
);

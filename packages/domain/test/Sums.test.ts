import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import { Kitty, KittyApi } from "./fixtures/Kitty.model.ts";
import { Sieve, SieveApi } from "./fixtures/Sieve.model.ts";

// Rules that add and subtract what every instance holds and what every event records. Both
// models came from `bench/corpus`, which first showed that none of these was proved.

const rules = (model: Model.Any, api: Api.Any, file: string) =>
  Verify.report(model, {
    source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
    apis: [api],
    depth: 3,
    walks: { count: 0 },
  }).pipe(
    Effect.map((report) => Object.fromEntries(report.rules.map((rule) => [rule.name, rule]))),
    Effect.provide(NodeServices.layer),
  );

it.effect(
  "what is held is what came in less what went out: sums added and taken from each other",
  () =>
    Effect.gen(function* () {
      const kitty = yield* rules(Kitty, KittyApi, "Kitty");
      expect(kitty["Kitty.PurseHoldsWhatCameIn"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "no more went out than came in: a sum of amounts none below nothing is not below nothing",
  () =>
    Effect.gen(function* () {
      // It follows from the rule above and from no purse being overdrawn, which is said
      // of each purse: so what the purses hold between them is not below nothing either.
      const kitty = yield* rules(Kitty, KittyApi, "Kitty");
      expect(kitty["Kitty.PurseDrawsNoMoreThanFills"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a purse that gives whatever is asked breaks it, and is not proved",
  () =>
    Effect.gen(function* () {
      const sieve = yield* rules(Sieve, SieveApi, "Sieve");
      expect(sieve["Sieve.PurseDrawsNoMoreThanFills"]).toMatchObject({ standing: "broken" });
      expect(sieve["Sieve.PurseNeverOverdrawn"]).toMatchObject({ standing: "broken" });
      // What it holds is still what came in less what went out, below nothing or not.
      expect(sieve["Sieve.PurseHoldsWhatCameIn"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import { Courier, CourierApi } from "./fixtures/Courier.model.ts";
import { Funnel, FunnelApi } from "./fixtures/Funnel.model.ts";
import { Kitty, KittyApi } from "./fixtures/Kitty.model.ts";
import { Redo, RedoApi } from "./fixtures/Redo.model.ts";
import { Sieve, SieveApi } from "./fixtures/Sieve.model.ts";
import { Spout, SpoutApi } from "./fixtures/Spout.model.ts";

// Rules that add and subtract what every instance holds and what every event records. Both
// models came from `bench/corpus`, which first showed that none of these was proved.

const rules = (model: Model.Any, api: Api.Any, file: string) =>
  Verify.replayed(model, {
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

it.effect(
  "a rule a policy keeps by sending to another aggregate is proved: the step reaches an instance in any state",
  () =>
    Effect.gen(function* () {
      // Whatever is drawn from a purse, a policy puts into a crate nobody else can fill: the
      // crate it reaches is one the step did not start from, in any state its rules allow.
      const funnel = yield* rules(Funnel, FunnelApi, "Funnel");
      expect(funnel["Funnel.CrateFilledNoMoreThanPurseDrawn"]).toMatchObject({
        standing: "proved",
      });
    }),
  120_000,
);

it.effect(
  "a policy that puts in one more than was drawn breaks it, and is not proved",
  () =>
    Effect.gen(function* () {
      const spout = yield* rules(Spout, SpoutApi, "Spout");
      expect(spout["Spout.CrateFilledNoMoreThanPurseDrawn"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule a saga keeps across aggregates is proved: the step goes on through the saga a policy starts",
  () =>
    Effect.gen(function* () {
      // A ticket is done only once its saga drew what it asked for: what the done tickets
      // asked for is what was drawn, and nobody but the saga can finish one.
      const courier = yield* rules(Courier, CourierApi, "Courier");
      expect(courier["Courier.TicketDoneWasDrawn"]).toMatchObject({ standing: "proved" });
      expect(courier["Courier.TicketDoneIsWhatWasDrawn"]).toMatchObject({ standing: "proved" });
      expect(courier["Courier.TicketEndsOnce"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a saga that has run does not run again: a ticket asked a second time is left asked, and that is not proved away",
  () =>
    Effect.gen(function* () {
      // A proof's step starts from any model, so a run under the ticket's key may have
      // started long before. Starting it again does nothing.
      const redo = yield* rules(Redo, RedoApi, "Redo");
      expect(redo["Redo.NoTicketLeftAsked"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

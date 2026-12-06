import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import {
  Careless,
  CarelessApi,
  Crowded,
  CrowdedApi,
  Echoing,
  EchoingApi,
  Errands,
  ErrandsApi,
  Notes,
  NotesApi,
} from "./fixtures/Errand.model.ts";

// A rule about each instance of one aggregate that no command keeps by itself, because a
// saga or a policy is what ends what the command began. One instance is searched among
// any others: callers send to it alone, and every other instance its reactions reach is in
// any state its rules allow. Where that runs out, and nothing but the one's own reactions
// writes to it, the rule holds of every instance in every sequence.

const rules = (model: Model.Any, api: Api.Any, depth: number) =>
  Verify.replayed(model, {
    source: new URL("./fixtures/Errand.model.ts", import.meta.url),
    apis: [api],
    depth,
    walks: { count: 0 },
  }).pipe(
    Effect.map((report) => Object.fromEntries(report.rules.map((rule) => [rule.name, rule]))),
    Effect.provide(NodeServices.layer),
  );

it.effect(
  "a rule a saga keeps is proved of every instance, and so is what holds in the end",
  () =>
    Effect.gen(function* () {
      const errands = yield* rules(Errands, ErrandsApi, 1);
      expect(errands["Errands.NoErrandIsLeftAsked"]).toMatchObject({ standing: "proved" });
      expect(errands["Errands.EveryErrandEnds"]).toMatchObject({
        standing: "proved",
        kind: "eventually",
      });
    }),
  120_000,
);

it.effect(
  "the other instances are in any state: a rule only a shut depot breaks is not proved",
  () =>
    Effect.gen(function* () {
      // Three knocks and an errand break it. One command gets nowhere near.
      const short = yield* rules(Careless, CarelessApi, 1);
      expect(short["Careless.NoErrandIsLeftAsked"]).toMatchObject({ standing: "checked" });
      const long = yield* rules(Careless, CarelessApi, 4);
      expect(long["Careless.NoErrandIsLeftAsked"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule another aggregate's event breaks is not proved by one instance",
  () =>
    Effect.gen(function* () {
      const short = yield* rules(Echoing, EchoingApi, 1);
      expect(short["Echoing.NoErrandIsLeftAsked"]).toMatchObject({ standing: "checked" });
      // An errand runs to its end, and a knock asks it again.
      const long = yield* rules(Echoing, EchoingApi, 2);
      expect(long["Echoing.NoErrandIsLeftAsked"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule only two instances break, through a saga they share, is not proved by one",
  () =>
    Effect.gen(function* () {
      const short = yield* rules(Crowded, CrowdedApi, 1);
      expect(short["Crowded.NoErrandIsLeftAsked"]).toMatchObject({ standing: "checked" });
      // Two errands of one depot: the second starts no run.
      const long = yield* rules(Crowded, CrowdedApi, 2);
      expect(long["Crowded.NoErrandIsLeftAsked"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a schedule that comes due and changes nothing is still a move: what follows it is run",
  () =>
    Effect.gen(function* () {
      // Revived before it lapsed, which does nothing, and then lapsed for good. One command
      // has its schedules come due in the order they were made, and that order keeps the rule.
      const short = yield* rules(Notes, NotesApi, 1);
      expect(short["Notes.NoNoteStaysLapsed"]).toMatchObject({ standing: "checked" });
      const long = yield* rules(Notes, NotesApi, 3);
      expect(long["Notes.NoNoteStaysLapsed"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

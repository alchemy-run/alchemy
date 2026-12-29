import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Awnings, AwningsApi } from "./fixtures/Awning.model.ts";
import { Echoes, EchoesApi } from "./fixtures/Echo.model.ts";
import { Springs, SpringsApi } from "./fixtures/Idle.model.ts";
import { Shelf, ShelfApi, Still, StillApi } from "./fixtures/Label.model.ts";
import { Counted, CountedApi, Mumbling, MumblingApi } from "./fixtures/Mumble.view.ts";
import { Belfry, BelfryApi } from "./fixtures/Peal.model.ts";
import { Tray, TrayApi } from "./fixtures/Recast.model.ts";
import { LongRow, LongRowApi, Row, RowApi } from "./fixtures/Row.model.ts";

// Each test here is of a place where the engine was made wrong on purpose, by
// `crates/symbolic/mutants.py`, and no test said so. It fails on the engine made wrong.

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

const standings = (report: Native.Report) =>
  Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));

it.effect(
  "a decision that records nothing is not a step a rule is asked of",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Springs, {
        source: fixture("Idle.model.ts"),
        apis: [SpringsApi],
        proofs: false,
        depth: 2,
      });
      expect(report.unread ?? []).toEqual([]);
      // Winding two springs by nothing leaves both slack, and neither rule is said of that.
      expect(standings(report)).toEqual({
        "Spring.IsWound": "checked",
        "Coil.WoundFurther": "checked",
        "Pair.BothAreWoundFurther": "checked",
      });
      // A decision that reads a spring and a coil and records on the spring: what a coil says of each
      // change is asked of the one it recorded on, and proved, not of the one it only read.
      const proved = yield* Native.check(Springs, {
        source: fixture("Idle.model.ts"),
        apis: [SpringsApi],
        proofs: true,
        depth: 1,
      });
      expect(standings(proved)).toEqual({
        "Spring.IsWound": "checked",
        "Coil.WoundFurther": "proved",
        "Pair.BothAreWoundFurther": "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a command and what reacts to it are no one step where another command can land between",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Echoes, {
        source: fixture("Echo.model.ts"),
        apis: [EchoesApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      const rule = report.rules.find((one) => one.name === "EchoedIsWhatWasCalled")!;
      // Two calls and then two answers: both answer with the second.
      expect(rule.standing).toBe("broken");
      expect(rule.trace?.map((step) => step.trim().split(" ")[0])).toEqual([
        "Call",
        "Call",
        "↳",
        "↳",
      ]);
      // A search of one command does not get there, and no proof says the rule holds.
      const shallow = yield* Native.check(Echoes, {
        source: fixture("Echo.model.ts"),
        apis: [EchoesApi],
        proofs: true,
        depth: 1,
      });
      // What is poured is caught in a step with its pour: proved, with a well in the model
      // whose calls are no step with their answers.
      expect(standings(shallow)).toEqual({
        CaughtNoMoreThanPoured: "proved",
        EchoedIsWhatWasCalled: "checked",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "what a saga sends is a step of its own where no proof follows the policy that starts it",
  () =>
    Effect.gen(function* () {
      const check = (depth?: number) =>
        Native.check(Belfry, {
          source: fixture("Peal.model.ts"),
          apis: [BelfryApi],
          proofs: true,
          ...(depth === undefined ? {} : { depth }),
        });
      const whole = yield* check();
      expect(whole.unread ?? []).toEqual([]);
      // Two rings land before the one chime.
      const rule = whole.rules.find((one) => one.name === "ChimedNoMoreThanRung")!;
      expect(rule.standing).toBe("broken");
      expect(rule.trace?.filter((step) => !step.trim().startsWith("↳")).length).toBe(2);
      // One ring does not get there, and no proof says the rule holds.
      expect(standings(yield* check(1))).toEqual({ ChimedNoMoreThanRung: "checked" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a rewrite of an event a projection takes leaves what the projection was given something else",
  () =>
    Effect.gen(function* () {
      const source = fixture("Label.model.ts");
      // With nothing that changes what was recorded, the rule is proved.
      const still = yield* Native.check(Still, { source, apis: [StillApi], proofs: true });
      expect(still.unread ?? []).toEqual([]);
      expect(standings(still)).toEqual({ NoLabelSaysMoreThanTwo: "proved" });
      // With a rewrite that doubles what was put in, it is broken, and no proof says otherwise.
      const shelf = yield* Native.check(Shelf, { source, apis: [ShelfApi], proofs: true });
      expect(shelf.unread ?? []).toEqual([]);
      expect(standings(shelf)).toEqual({ NoLabelSaysMoreThanTwo: "broken" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "nothing is proved through a view that emits what is no event",
  () =>
    Effect.gen(function* () {
      const source = fixture("Mumble.view.ts");
      const counted = yield* Native.check(Counted, {
        source,
        apis: [CountedApi],
        proofs: true,
        depth: 1,
      });
      expect(standings(counted)).toEqual({ NoCountIsBelowNothing: "proved" });
      // A platform stops where a view gives back something that is no event: what the view
      // holds after that is nothing a proof speaks for.
      const mumbling = yield* Native.check(Mumbling, {
        source,
        apis: [MumblingApi],
        proofs: true,
        depth: 1,
      });
      expect(standings(mumbling)).toEqual({ NoCountIsBelowNothing: "checked" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a rewrite that makes an event another kind changes what a rule adds up of it",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Tray, {
        source: fixture("Recast.model.ts"),
        apis: [TrayApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      // What a rule makes of a pouring is a list of one, and of a spill a list of none.
      expect(standings(report)).toEqual({ PouredIsAtLeastOneEach: "broken" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a command is proved with what reacts to it as far as three hand-ons deep, and no further",
  () =>
    Effect.gen(function* () {
      const source = fixture("Row.model.ts");
      const row = yield* Native.check(Row, { source, apis: [RowApi], proofs: true, depth: 1 });
      expect(standings(row)).toEqual({ TheLastIsGivenNoMoreThanTheFirst: "proved" });
      const long = yield* Native.check(LongRow, {
        source,
        apis: [LongRowApi],
        proofs: true,
        depth: 1,
      });
      expect(standings(long)).toEqual({ TheLastIsGivenNoMoreThanTheFirst: "checked" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a view has no row it was told nothing for, and holds what its code makes of what it was told",
  () =>
    Effect.gen(function* () {
      const check = (options: { readonly proofs: boolean; readonly limit?: number }) =>
        Native.check(Awnings, {
          source: fixture("Awning.model.ts"),
          apis: [AwningsApi],
          ...options,
        });
      const wrong = ["EveryAwningHasAShade", "AnAwningMeansAStreet", "NeverSixTooMany"];
      const searched = yield* check({ proofs: false, limit: 500 });
      expect(searched.unread ?? []).toEqual([]);
      const broken = searched.rules.filter((rule) => rule.standing === "broken");
      expect(broken.map((rule) => rule.name)).toEqual(wrong);
      // With next to no search beside it, a proof says none of those holds, and still proves
      // each that does.
      const proved = yield* check({ proofs: true, limit: 1 });
      expect(proved.refuted ?? []).toEqual([]);
      const rest = searched.rules.map((rule) => rule.name).filter((name) => !wrong.includes(name));
      expect(
        proved.rules.filter((rule) => rule.standing === "proved").map((rule) => rule.name),
      ).toEqual(rest);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

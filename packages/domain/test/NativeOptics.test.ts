import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as badge from "./fixtures/optics/Badge.model.ts";
import * as cubby from "./fixtures/optics/Cubby.model.ts";
import * as lid from "./fixtures/optics/Lid.model.ts";
import * as pantry from "./fixtures/optics/Pantry.model.ts";
import * as ration from "./fixtures/optics/Ration.model.ts";
import * as teller from "./fixtures/optics/Teller.model.ts";
import * as thrown from "./fixtures/optics/Thrown.model.ts";

// Models written with effect/Optic and the helpers a schema carries: a tagged union's
// guards, match and cases, `Predicate.isTagged`, a schema's `make`. Each holds one command
// that breaks a rule, which has to be found, and the rest has to be proved.

const source = (name: string) => new URL(`./fixtures/optics/${name}.model.ts`, import.meta.url);

const standings = (report: Native.Report) =>
  Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));

it.effect(
  "a tagged union's guards, match, matchOrElse, isAnyOf and cases are run, and Predicate.isTagged",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(teller.Tellers, {
        source: source("Teller"),
        apis: [teller.TellersApi],
        depth: 3,
      });
      expect(report.unread ?? []).toEqual([]);
      // Rush serves whoever is not there: the queue goes below nothing, which the rule
      // refuses and the schema of the state does too. Nothing is proved of an aggregate a
      // command takes out of its schema.
      expect(standings(report)).toEqual({
        "Teller.NeverNegative": "broken",
        "Teller.ServingNeverStops": "checked",
      });
      const [broken, checked] = report.rules;
      expect(broken?.trace?.map((step) => step.split(" ")[0])).toEqual(["OpenTeller", "Rush"]);
      expect(checked?.unproved).toContain("Rush is not shown to leave a state its schema allows");
      // Without Rush, both rules are proved of every state and every command, and no search
      // is left to run.
      const tidy = yield* Native.check(teller.TidyTellers, {
        source: source("Teller"),
        apis: [teller.TidyTellersApi],
      });
      expect(tidy.unread ?? []).toEqual([]);
      expect(standings(tidy)).toEqual({
        "TidyTeller.NeverNegative": "proved",
        "TidyTeller.ServingNeverStops": "proved",
      });
      expect(tidy.states).toBe(1);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

const check = (file: string, model: object, api: object, options: object = {}) =>
  Native.check(model as never, { source: source(file), apis: [api as never], ...options });

const last = (report: Native.Report, rule: string) =>
  report.rules
    .find((one) => one.name === rule)
    ?.trace?.at(-1)
    ?.split(" ")[0];

it.effect(
  "an instance of a class is written through Schema.toIso, and a key written into it is not run",
  () =>
    Effect.gen(function* () {
      const report = yield* check("Badge", badge.Badges, badge.BadgesApi);
      // Penalize takes points the card does not have.
      expect(standings(report)).toEqual({
        "Badge.PointsNeverNegative": "broken",
        "Badge.LevelWithinPoints": "broken",
      });
      expect(last(report, "Badge.PointsNeverNegative")).toBe("Penalize");
      // Polish writes a key into the card itself, which throws when it runs.
      expect(report.unread).toEqual([
        expect.stringMatching(
          /^Badge\.model\.ts:96: .*instance of a class, which throws.*Schema\.toIso/,
        ),
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "getResult, pick, Result.match, Effect.fromResult and mapError are run, and a command that overfills is found",
  () =>
    Effect.gen(function* () {
      const report = yield* check("Cubby", cubby.Cubbys, cubby.CubbysApi);
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({ "Cubby.NeverOverfull": "broken" });
      expect(last(report, "Cubby.NeverOverfull")).toBe("Cram");
      // Without Cram the rule holds in every model reached.
      const tidy = yield* check("Cubby", cubby.TidyCubbys, cubby.TidyCubbysApi, { depth: 4 });
      expect(tidy.unread ?? []).toEqual([]);
      expect(standings(tidy)).toEqual({ "TidyCubby.NeverOverfull": "checked" });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "at, optionalKey, makeOptional, some, forEach with refine, getAll and modifyAll are run",
  () =>
    Effect.gen(function* () {
      const report = yield* check("Pantry", pantry.Pantrys, pantry.PantrysApi, { depth: 3 });
      expect(report.unread ?? []).toEqual([]);
      // Spill takes from every jar that holds anything, however little it holds.
      expect(standings(report)).toEqual({
        "Pantry.NoJarBelowZero": "broken",
        "Pantry.FlourNeverNegative": "checked",
        "Pantry.HeaviestIsAWeight": "checked",
      });
      expect(last(report, "Pantry.NoJarBelowZero")).toBe("Spill");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "makeIso, makeLens, makePrism, fromChecks, check, entries, none, success, omit and set are run",
  () =>
    Effect.gen(function* () {
      // A search tries a field with the values the model's guards turn on, by the field's
      // name: Heat refuses a `kcal` below nothing, so Burn's is tried at and below nothing
      // only. Here it is tried above too.
      const report = yield* check("Ration", ration.Rations, ration.RationsApi, {
        depth: 3,
        values: { kcal: [-1, 0, 1] },
      });
      expect(report.unread ?? []).toEqual([]);
      // Burn takes energy without asking how much is left.
      expect(standings(report)).toEqual({
        "Ration.PortionsArePositive": "checked",
        "Ration.EnergyNeverNegative": "broken",
        "Ration.StockNeverNegative": "checked",
        "Ration.ServedOnce": "checked",
      });
      expect(last(report, "Ration.EnergyNeverNegative")).toBe("Burn");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "what throws when it runs is not run: each rule says why",
  () =>
    Effect.gen(function* () {
      const report = yield* check("Thrown", thrown.Stacks, thrown.StacksApi);
      expect(standings(report)).toEqual({
        "Stack.WritesIntoAnInstance": "skipped",
        "Stack.MakesWhatItsSchemaRefuses": "skipped",
        "Stack.ReadsIntoNothing": "skipped",
        "Stack.GetsThroughAPrism": "skipped",
        "Stack.Holds": "checked",
      });
      const why = (rule: string) =>
        (report.unread ?? []).find((note) => note.startsWith(`Stack.${rule} `)) ?? "";
      expect(why("WritesIntoAnInstance")).toContain("Focus through Schema.toIso(Class)");
      expect(why("MakesWhatItsSchemaRefuses")).toContain(
        "Chip made of fields its schema refuses, which throws",
      );
      expect(why("ReadsIntoNothing")).toContain("read of .a of nothing, which throws");
      expect(why("GetsThroughAPrism")).toContain("an optic of this kind does not have");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a state that holds an Option is proved of, and a command that breaks a rule of it is found",
  () =>
    Effect.gen(function* () {
      const tidy = yield* Native.check(lid.TidyLids, {
        source: source("Lid"),
        apis: [lid.TidyLidsApi],
      });
      expect(tidy.unread ?? []).toEqual([]);
      expect(tidy.rules.map((rule) => rule.unproved)).toEqual([undefined, undefined]);
      expect(standings(tidy)).toEqual({
        "TidyLid.OpenedAtAMoment": "proved",
        "TidyLid.TurnsNeverNegative": "proved",
      });
      // Force opens it at a moment that is none: found, and the other rule still proved.
      const report = yield* Native.check(lid.Lids, { source: source("Lid"), apis: [lid.LidsApi] });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        "Lid.OpenedAtAMoment": "broken",
        "Lid.TurnsNeverNegative": "proved",
      });
      expect(report.rules[0]?.trace?.at(-1)).toContain("Force");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

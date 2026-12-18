import * as Prove from "@alchemy.run/domain/Prove";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Badge, Card } from "./fixtures/Badge.aggregate.ts";
import { Cubby, TidyCubby } from "./fixtures/Cubby.aggregate.ts";
import { Pantry } from "./fixtures/Pantry.aggregate.ts";
import { Ration } from "./fixtures/Ration.aggregate.ts";
import { Teller } from "./fixtures/Teller.aggregate.ts";

// Handlers written with effect/Optic, Result, Array, the helpers of a tagged
// union and the constructors of a schema. Each of these once stopped the
// prover, and with it Verify, whose search runs the same interpreter. Every
// fixture holds one command that breaks a rule, which must be found.

const source = (name: string) => ({
  source: new URL(`./fixtures/${name}.aggregate.ts`, import.meta.url),
});

const verdictsOf = (report: Prove.Report, rule: string) =>
  Object.fromEntries(
    [...report.invariants, ...report.transitions]
      .find((entry) => entry.name === rule)!
      .commands.map((command) => [command.command, command.verdict]),
  );

it.effect(
  "getResult, pick, Result and Effect.fromResult are read, and a command that overfills is found",
  () =>
    Effect.gen(function* () {
      const report = yield* Prove.report(Cubby, source("Cubby"));
      const verdicts = verdictsOf(report, "NeverOverfull");
      for (const command of ["Rent", "Store", "Take"])
        expect(verdicts[command]).toEqual({ _tag: "Proved" });
      expect(verdicts.Cram).toMatchObject({ _tag: "Violated" });
      if (verdicts.Cram?._tag !== "Violated") return;
      const { state, after } = verdicts.Cram.counterexample as {
        readonly state: { readonly _tag: string };
        readonly after: { readonly items: number; readonly limit: number };
      };
      expect(state._tag).toBe("Rented");
      expect(after.items).toBeGreaterThan(after.limit);
      expect(report.commands.every((command) => command.schema._tag === "Proved")).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "Verify proves a model written with optics, and finds the sequence that breaks one",
  () =>
    Effect.gen(function* () {
      const tidy = yield* Verify.aggregate(TidyCubby, source("Cubby"));
      expect(tidy.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["NeverOverfull", "proved"],
      ]);
      const failed = yield* Verify.aggregate(Cubby, source("Cubby")).pipe(Effect.flip);
      expect(failed._tag).toBe("NotVerified");
      if (failed._tag !== "NotVerified") return;
      expect(failed.report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["NeverOverfull", "broken"],
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "the helpers of a tagged union and Predicate.isTagged are read, and cases.X.make adds the tag",
  () =>
    Effect.gen(function* () {
      const report = yield* Prove.report(Teller, source("Teller"));
      const verdicts = verdictsOf(report, "NeverNegative");
      for (const command of ["OpenTeller", "Join", "Serve", "Pause", "Close"])
        expect(verdicts[command]).toEqual({ _tag: "Proved" });
      expect(verdicts.Rush).toMatchObject({ _tag: "Violated" });
      for (const command of ["OpenTeller", "Join", "Serve", "Pause", "Close", "Rush"])
        expect(verdictsOf(report, "ServingNeverStops")[command]).toEqual({ _tag: "Proved" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "at, optionalKey, makeOptional, some and a forEach with refine are read, as far as the lists tried",
  () =>
    Effect.gen(function* () {
      const report = yield* Prove.report(Pantry, source("Pantry"));
      for (const rule of ["NoJarBelowZero", "FlourNeverNegative", "HeaviestIsAWeight"]) {
        const verdicts = verdictsOf(report, rule);
        for (const command of ["AddJar", "Refill", "Scoop", "UseFlour", "Note"])
          expect(verdicts[command]).toMatchObject({
            _tag: "Bounded",
            reason: expect.stringContaining("up to 2 items, and its schema sets no most"),
          });
      }
      const spill = verdictsOf(report, "NoJarBelowZero").Spill;
      expect(spill).toMatchObject({ _tag: "Violated" });
      if (spill?._tag !== "Violated") return;
      const { after } = spill.counterexample as {
        readonly after: { readonly jars: ReadonlyArray<{ readonly grams: number }> };
      };
      expect(after.jars.some((jar) => jar.grams < 0)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "makeIso, makeLens, makePrism, fromChecks, check, entries, none, success, omit and set are read, over every list a bounded schema allows",
  () =>
    Effect.gen(function* () {
      const report = yield* Prove.report(Ration, source("Ration"));
      const kept = ["Portion", "Heat", "Halve", "Open", "Serve", "Stock"];
      for (const rule of ["PortionsArePositive", "StockNeverNegative", "ServedOnce"]) {
        const verdicts = verdictsOf(report, rule);
        for (const command of [...kept, "Burn"])
          expect([rule, command, verdicts[command]]).toEqual([rule, command, { _tag: "Proved" }]);
      }
      const energy = verdictsOf(report, "EnergyNeverNegative");
      for (const command of kept) expect(energy[command]).toEqual({ _tag: "Proved" });
      expect(energy.Burn).toMatchObject({ _tag: "Violated" });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "an instance of a class is written through Schema.toIso, and a write into it is caught",
  () =>
    Effect.gen(function* () {
      const report = yield* Prove.report(Badge, source("Badge"));
      const verdicts = verdictsOf(report, "PointsNeverNegative");
      for (const command of ["Earn", "Redeem", "Promote", "Reissue"])
        expect(verdicts[command]).toEqual({ _tag: "Proved" });
      // A key written into an instance throws when it runs.
      expect(verdicts.Polish).toMatchObject({
        _tag: "NotTranslated",
        reason: expect.stringContaining("Schema.toIso"),
      });
      expect(verdicts.Penalize).toMatchObject({ _tag: "Violated" });
      if (verdicts.Penalize?._tag !== "Violated") return;
      // The counterexample holds a real instance, which the real code was run on.
      const { state, after } = verdicts.Penalize.counterexample as {
        readonly state: { readonly card: Card };
        readonly after: { readonly card: Card };
      };
      expect(state.card).toBeInstanceOf(Card);
      expect(after.card).toBeInstanceOf(Card);
      expect(after.card.points).toBeLessThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

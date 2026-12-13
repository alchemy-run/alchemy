import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Echoes, EchoesApi } from "./fixtures/Echo.model.ts";
import { Springs, SpringsApi } from "./fixtures/Idle.model.ts";

// Each test here is of a place where the engine was made wrong on purpose, by
// `crates/formal-effect/mutants.py`, and no test said so. It fails on the engine made wrong.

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

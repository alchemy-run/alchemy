import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vitest";
import { CarryForwardLive, Journal, JournalApi, LogLive } from "./fixtures/Journal.model.ts";

// A test runner can run the prover outside its own modules: vitest does, for a
// package installed from the registry. The prover's load of a file is then a
// second one, with classes that are not the test's, and each is paired with
// the test's by its name.

const story = Story.make(Journal, { layer: Layer.mergeAll(LogLive, CarryForwardLive) });

it.effect(
  "a model whose files are loaded a second time is verified as the test's classes",
  () =>
    Effect.gen(function* () {
      // Every file the prover imports from here on is loaded again.
      vi.resetModules();
      const report = yield* Verify.model(Journal, { apis: [JournalApi], depth: 2, story });
      expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["Note.EditsAreCounted", "proved"],
        // The rule reads the projection: it is followed, not set aside.
        ["Journal.EveryNoteIsLogged", "checked"],
      ]);
      expect(report.explored.projections).toEqual(["Log"]);
      expect(report.changes.map((change) => [change.name, change.standing])).toEqual([
        ["CarryForward", "proved"],
        // Proved through the compaction it is given.
        ["Redact", "proved"],
        ["Redact.CarryForward", "checked"],
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

import * as Prove from "@alchemy.run/domain/Prove";
import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vitest";
import {
  CarryForward,
  CarryForwardLive,
  Journal,
  JournalApi,
  LogLive,
  Redact,
} from "./fixtures/Journal.model.ts";

// A test runner can run the prover outside its own modules: vitest does, for a
// package installed from the registry. The prover's load of a file is then a
// second one, with classes that are not the test's, and each is paired with
// the test's by its name.

const story = Story.make(Journal, { layer: Layer.mergeAll(LogLive, CarryForwardLive) });
const source = new URL("./fixtures/Journal.model.ts", import.meta.url);

it.effect(
  "a model whose files are loaded a second time is replayed as the test's classes",
  () =>
    Effect.gen(function* () {
      // Every file the prover imports from here on is loaded again.
      vi.resetModules();
      const report = yield* Verify.replay(Journal, {
        apis: [JournalApi],
        depth: 2,
        story,
        walks: { count: 5 },
        histories: 30,
      });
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

it.effect(
  "a rewrite and a compaction loaded a second time are found in their file",
  () =>
    Effect.gen(function* () {
      vi.resetModules();
      const compaction = yield* Prove.compactionReport(CarryForward, { source });
      expect([compaction.lossless._tag, compaction.standing._tag]).toEqual(["Proved", "Proved"]);
      const rewrite = yield* Prove.rewriteReport(Redact, {
        source,
        compactions: [{ compaction: CarryForward, source }],
      });
      expect(rewrite.invariants.flatMap((rule) => rule.steps.map((step) => step.step))).toEqual([
        "Write",
        "CarryForward",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

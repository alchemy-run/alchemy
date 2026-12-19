import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FireLive, Jobs, JobsApi } from "./fixtures/Deadline.model.ts";
import { NotifierLive, Tasks, TasksApi } from "./fixtures/Dying.model.ts";
import {
  ExpiryLive,
  Holds,
  HoldsApi,
  Misarmed,
  MisarmedApi,
  MisarmLive,
  Rearmed,
  RearmedApi,
  RearmLive,
} from "./fixtures/Pause.model.ts";

// The bugs Explore (#2825) found by running a model under every order of moves: here the
// engine finds them, and `real` sends what it found to the real model.

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

const rule = (report: Verify.Report, name: string) =>
  report.rules.find((one) => one.name === name)!;

it.effect(
  "an expiry that lands during a pause is spent, and a resumed hold stays held",
  () =>
    Effect.gen(function* () {
      // The expiry is scheduled at a time made with `DateTime.makeUnsafe`.
      const report = yield* Verify.report(Holds, {
        source: fixture("Pause.model.ts"),
        apis: [HoldsApi],
        real: { layer: ExpiryLive },
      });
      expect(report.unread ?? []).toEqual([]);
      const broken = rule(report, "Holds.NoHoldStaysHeld");
      expect(broken.standing).toBe("broken");
      expect(broken.trace).toEqual([
        'PlaceHold {"_tag":"PlaceHold","id":"hold-1"}',
        "  ↳ Expiry",
        'PauseHold {"_tag":"PauseHold","id":"hold-1"}',
        "  ⏱ ExpireHold",
        'ResumeHold {"_tag":"ResumeHold","id":"hold-1"}',
      ]);
      // A run in memory is not driven to a scheduled command landing, so this is not sent.
      expect(broken.real).toEqual({
        outcome: "not sent",
        why: "a step that is no command: ⏱ ExpireHold",
      });
      // Armed again on resume, every hold ends expired.
      const fixed = yield* Verify.report(Rearmed, {
        source: fixture("Pause.model.ts"),
        apis: [RearmedApi],
        real: { layer: Layer.mergeAll(ExpiryLive, RearmLive) },
      });
      expect(fixed.unread ?? []).toEqual([]);
      // Proved, not searched: the times a hold expires at have no end to run through.
      expect(rule(fixed, "Rearmed.NoHoldStaysHeld").standing).toBe("proved");
      // Two policies answer for a hold only where each arms the hold it reacts to.
      const other = yield* Verify.report(Misarmed, {
        source: fixture("Pause.model.ts"),
        apis: [MisarmedApi],
        real: { layer: Layer.mergeAll(ExpiryLive, MisarmLive) },
      });
      expect(other.unread ?? []).toEqual([]);
      expect(rule(other, "Misarmed.NoHoldStaysHeld").standing).toBe("broken");
    }).pipe(Effect.provide(NodeServices.layer)),
  180_000,
);

it.effect(
  "a caller acts after a deadline and before the command scheduled at it lands",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Jobs, {
        source: fixture("Deadline.model.ts"),
        apis: [JobsApi],
        real: { layer: FireLive },
      });
      expect(report.unread ?? []).toEqual([]);
      const broken = rule(report, "Job.NeverDoneLate");
      expect(broken.standing).toBe("broken");
      expect(broken.trace).toEqual([
        'ArmJob {"_tag":"ArmJob","id":"job-1"}',
        "  ⏲ a day passes",
        'FinishJob {"_tag":"FinishJob","id":"job-1"}',
      ]);
      // A run in memory is not driven a day on, so this is not sent either.
      expect(broken.real).toEqual({
        outcome: "not sent",
        why: "a step that is no command: ⏲ a day passes",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  180_000,
);

it.effect(
  "a policy that dies fails the verification",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Tasks, {
        source: fixture("Dying.model.ts"),
        apis: [TasksApi],
        real: { layer: NotifierLive },
      });
      // The engine does not run a die, says so, and the verification fails on it; the real
      // runs say the reaction died.
      expect(report.unread).toEqual([
        "Dying.model.ts:40: Effect.die, which the engine has no model for",
      ]);
      expect(Verify.render(report)).toContain("a reaction died: Cause([Die(Broken)])");
    }).pipe(Effect.provide(NodeServices.layer)),
  180_000,
);

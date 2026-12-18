import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  Idle,
  IdleApi,
  IdlerLive,
  ShirkerLive,
  Stalled,
  StalledApi,
} from "./fixtures/Errands.model.ts";
import { Kiosk, KioskApi } from "./fixtures/Kiosk.model.ts";
import { AwardLive, BonusLive, Tally, TallyApi } from "./fixtures/Tally.model.ts";

// What the engine finds is held against the code: with `real`, each sequence it reports is
// sent to the real model in memory, and the rule is called on what its instances then hold.

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

it.effect(
  "a rule the engine breaks is broken by the real model too, sent the same commands",
  () =>
    Effect.gen(function* () {
      // The one who would drop an errand never does: it is left asked.
      const report = yield* Verify.report(Idle, {
        source: fixture("Errands.model.ts"),
        apis: [IdleApi],
        real: { layer: IdlerLive },
      });
      const rule = report.rules.find((one) => one.name === "Idle.NoErrandLeftAsked")!;
      expect(rule.standing).toBe("broken");
      expect(rule.real).toEqual({ outcome: "confirmed" });
      expect(Verify.render(report)).toContain(
        "      the real model does the same when it is sent this",
      );
      // A sequence with a step a run in memory is not driven to is not sent, and says which:
      // here a policy that is handed its event a second time.
      const stalled = yield* Verify.report(Stalled, {
        source: fixture("Errands.model.ts"),
        apis: [StalledApi],
        real: { layer: ShirkerLive },
      });
      expect(stalled.rules.find((one) => one.name === "Stalled.NoErrandLeftAsked")?.real).toEqual({
        outcome: "not sent",
        why: "a step that is no command: ↳ Shirker, handling its event again",
      });
      // Without `real`, nothing is sent, and nothing is said of it.
      const plain = yield* Verify.report(Idle, {
        source: fixture("Errands.model.ts"),
        apis: [IdleApi],
      });
      expect(plain.rules.every((one) => one.real === undefined)).toBe(true);
      expect(Verify.render(plain)).not.toContain("the real model");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "what the model says can happen happens in the real model, sent the same commands",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Kiosk, {
        source: fixture("Kiosk.model.ts"),
        apis: [KioskApi],
        real: {},
      });
      const rule = report.rules.find((one) => one.name === "Kiosk.SomethingIsSold")!;
      expect(rule.standing).toBe("reached");
      expect(rule.real).toEqual({ outcome: "confirmed" });
      // A rule that is proved has no sequence to send.
      expect(report.rules.find((one) => one.standing === "proved")?.real).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule the engine breaks by an order a run in memory does not take says so under the rule",
  () =>
    Effect.gen(function* () {
      // Two policies react to one event, and the rule breaks where the bonus is given
      // before the award. The engine takes both orders, as a platform can. A run in memory
      // takes the one they are declared in, and keeps the rule.
      const report = yield* Verify.report(Tally, {
        source: fixture("Tally.model.ts"),
        apis: [TallyApi],
        real: { layer: Layer.mergeAll(AwardLive, BonusLive) },
      });
      const rule = report.rules.find((one) => one.name === "Tally.AnOpenRoundScoresTwo")!;
      expect(rule.standing).toBe("broken");
      expect(rule.real).toEqual({
        outcome: "differs",
        why: "the real model keeps the rule when it is sent the same, in the one order a run in memory takes what reacts at once",
      });
      // It stands broken all the same: the verification fails on the rule, as it did.
      expect(Verify.verified(report)).toBe(false);
      expect(Verify.render(report)).toContain(`      ${rule.real!.why}`);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Calendar, CalendarApi } from "./fixtures/Calendar.days.ts";
import { Card, ChargeLive, Checkout, CheckoutApi } from "./fixtures/Checkout.model.ts";
import {
  Idle,
  IdleApi,
  IdlerLive,
  ShirkerLive,
  Stalled,
  StalledApi,
} from "./fixtures/Errands.model.ts";
import { LaterVisits, LaterVisitsApi, Visits, VisitsApi } from "./fixtures/Guestbook.model.ts";
import { Kiosk, KioskApi } from "./fixtures/Kiosk.model.ts";
import { AwardLive, BonusLive, Tally, TallyApi } from "./fixtures/Tally.model.ts";
import { SwitchLive, Switched, SwitchedApi } from "./fixtures/Turns.model.ts";
import { Purse, PurseApi } from "./fixtures/Wallet.decimal.ts";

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
      // An event need not come twice: the shortest sequence is one a run in memory takes.
      const stalled = yield* Verify.report(Stalled, {
        source: fixture("Errands.model.ts"),
        apis: [StalledApi],
        real: { layer: ShirkerLive },
      });
      expect(stalled.rules.find((one) => one.name === "Stalled.NoErrandLeftAsked")?.real).toEqual({
        outcome: "confirmed",
      });
      // A sequence with a step a run in memory is not driven to is not sent, and says which:
      // here a policy that is handed its event a second time.
      const again = yield* Verify.report(Switched, {
        source: fixture("Turns.model.ts"),
        apis: [SwitchedApi],
        depth: 1,
        real: { layer: SwitchLive },
      });
      expect(again.rules.find((one) => one.name === "Switched.NoRoomIsDark")?.real).toEqual({
        outcome: "not sent",
        why: "a step that is no command: ↳ Switch reads Lamp, handling its event again",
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

it.effect(
  "the real model is run at random with what the engine sent, and breaks no rule the engine did not",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Kiosk, {
        source: fixture("Kiosk.model.ts"),
        apis: [KioskApi],
        real: { walks: { count: 20, length: 5, seed: 3 } },
      });
      expect(report.walked?.runs).toBe(20);
      expect(report.walked!.sent).toBeGreaterThan(20);
      expect(report.walked!.failures).toEqual([]);
      // What a run broke, the engine broke too: nothing is left over.
      expect(report.walked!.broke.filter((one) => one.standing !== "broken")).toEqual([]);
      expect(Verify.render(report)).toMatch(
        /Ran the real model 20 times at random, \d+ commands in all: no run broke a rule the engine did not/,
      );
      // The same seed picks the same runs.
      const again = yield* Verify.report(Kiosk, {
        source: fixture("Kiosk.model.ts"),
        apis: [KioskApi],
        real: { walks: { count: 20, length: 5, seed: 3 } },
      });
      expect(again.walked).toEqual(report.walked);
      // And told to run none, it runs none.
      const none = yield* Verify.report(Kiosk, {
        source: fixture("Kiosk.model.ts"),
        apis: [KioskApi],
        real: { walks: { count: 0 } },
      });
      expect(none.walked).toBeUndefined();

      // A model whose rule a run breaks: the engine breaks it too, so it is no fault of
      // the engine, and it is listed with the commands the run sent.
      const idle = yield* Verify.report(Idle, {
        source: fixture("Errands.model.ts"),
        apis: [IdleApi],
        real: { layer: IdlerLive },
      });
      const broke = idle.walked!.broke.find((one) => one.rule === "Idle.NoErrandLeftAsked");
      expect(broke?.standing).toBe("broken");
      expect(broke!.commands[0]).toMatch(/^AskErrand /);
      expect(idle.undone.filter((line) => line.includes("a run of the real model"))).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "an external system that answers with classes is answered with instances of them",
  () =>
    Effect.gen(function* () {
      // Card answers with a `Schema.Class`, a `Domain.Rejection` and a `Schema.TaggedError`,
      // and each rule breaks on one of them. The engine is given each class by its fields.
      const report = yield* Verify.report(Checkout, {
        source: fixture("Checkout.model.ts"),
        apis: [CheckoutApi],
        externals: [Card],
        real: { layer: ChargeLive },
      });
      expect(report.undone).toEqual([]);
      expect(Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
        "Checkout.NoPaymentIsCharged": "broken",
        "Checkout.NoPaymentIsRefused": "broken",
        "Checkout.NoPaymentIsPostponed": "broken",
      });
      // The real model, run at random, is answered with instances: Card's stub checks an
      // answer as an adapter's is checked, and a class takes only its own instances. A call
      // to Card that no step of the run asserts is no failure either.
      expect(report.walked!.failures).toEqual([]);
      expect(report.walked!.broke.map((one) => one.rule).sort()).toEqual([
        "Checkout.NoPaymentIsCharged",
        "Checkout.NoPaymentIsPostponed",
        "Checkout.NoPaymentIsRefused",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a sequence the engine starts at a later first time runs on the real model at that time",
  () =>
    Effect.gen(function* () {
      // A page turned holds the day the clock gave it. The engine starts each sequence at the
      // first of the times it is given, which need not be where a story's clock starts.
      const report = yield* Verify.report(Calendar, {
        source: fixture("Calendar.days.ts"),
        apis: [CalendarApi],
        depth: 1,
        scope: { ids: ["a"], times: ["59 days"] },
        real: { walks: { count: 0 }, histories: { count: 0 } },
      });
      expect(
        Object.fromEntries(
          report.rules
            .filter((rule) =>
              ["Calendar.Turns20260101", "Calendar.Turns20260301"].includes(rule.name),
            )
            .map((rule) => [rule.name, [rule.standing, rule.real]]),
        ),
      ).toEqual({
        "Calendar.Turns20260101": ["unreached", undefined],
        "Calendar.Turns20260301": ["reached", { outcome: "confirmed" }],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "an event that keeps the time decide was given is the event the real model records",
  () =>
    Effect.gen(function* () {
      const source = fixture("Guestbook.model.ts");
      // The engine's clock starts where a story's does: what it reads is what a run records.
      const plain = yield* Verify.model(Visits, { source, apis: [VisitsApi], depth: 1 });
      expect(plain.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["Visits.SignedTheDayItOpened", "reached"],
      ]);
      const real = yield* Verify.model(Visits, { source, apis: [VisitsApi], depth: 1, real: {} });
      expect(real.rules.map((rule) => rule.real)).toEqual([{ outcome: "confirmed" }]);
      // A sequence where time passes moves the real model's clock as far.
      const later = yield* Verify.model(LaterVisits, {
        source,
        apis: [LaterVisitsApi],
        depth: 1,
        real: {},
      });
      const next = later.rules.find((rule) => rule.name === "LaterVisits.SignedTheNextDay")!;
      expect(next.trace.map((line) => line.trim())).toEqual([
        "⏲ a day passes",
        'Sign {"_tag":"Sign","id":"guestbook-1"}',
      ]);
      expect(next.real).toEqual({ outcome: "confirmed" });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a value the library makes, named in values, reaches the engine and the real model as itself",
  () =>
    Effect.gen(function* () {
      // A decimal is held as text by its schema, and as a decimal by the code: the engine
      // and the real model are both given the decimal, and both find the spend that breaks
      // the limit.
      const report = yield* Verify.report(Purse, {
        source: fixture("Wallet.decimal.ts"),
        apis: [PurseApi],
        values: { id: ["one"], debit: [BigDecimal.fromStringUnsafe("100.01")] },
        depth: 1,
        real: { walks: { count: 1, length: 1, seed: 319 } },
      });
      const rule = report.rules.find((one) => one.name === "Wallet.WithinBudget")!;
      expect(rule.standing).toBe("broken");
      expect(rule.real).toEqual({ outcome: "confirmed" });
      expect(report.unread).toEqual([]);
      expect(report.handlers.left).toEqual([]);
      expect(report.walked?.failures).toEqual([]);
      expect(report.walked?.broke.map((one) => one.rule)).toEqual(["Wallet.WithinBudget"]);
      expect(Verify.render(report)).toContain(
        'Spend {"_tag":"Spend","debit":BigDecimal.make(10001n, 2),"id":"one"}',
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

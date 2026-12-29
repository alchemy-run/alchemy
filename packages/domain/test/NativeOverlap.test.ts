import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// What can happen at once, and what cannot. Two names of a decision can be one instance. A
// policy takes the events of one key in turn, and those of two keys at once. Two policies
// take turns with nobody. A view keeps the order of each instance, and of no two.

const check = (file: string, name: string, options: Partial<Native.Options> = {}) =>
  Effect.gen(function* () {
    const source = new URL(`./fixtures/${file}.model.ts`, import.meta.url);
    const module = (yield* Effect.promise(() => import(source.pathname))) as Record<string, never>;
    const report = yield* Native.check(module[name]!, {
      source,
      apis: [module[`${name}Api`]!],
      cache: false,
      depth: 2,
      ...options,
    });
    expect(report.unread ?? [], name).toEqual([]);
    expect(report.refuted ?? [], name).toEqual([]);
    const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
    const steps = (rule: string) =>
      (report.rules.find((one) => one.name === rule)?.trace ?? []).map((line) =>
        line.trim().split(" {")[0]!.trim(),
      );
    return { rules, steps, report };
  });

const example = (
  title: string,
  body: () => Effect.Effect<void, unknown, NodeServices.NodeServices>,
) => it.effect(title, () => body().pipe(Effect.provide(NodeServices.layer)), 120_000);

example("a decision on two instances of one aggregate is proved, as two and as one", () =>
  Effect.gen(function* () {
    const pouring = yield* check("Pairs", "Pouring");
    expect(pouring.rules).toEqual({
      HoldsWhatWasFilled: "proved",
      "Jar.NeverNegative": "proved",
      "Pour.NoneIsLost": "proved",
    });
    // What each jar becomes is right for two jars, and makes coins of one named twice.
    const overwriting = yield* check("Pairs", "Overwriting");
    expect(overwriting.rules).toEqual({
      "Jar.NeverNegative": "proved",
      "Overwrite.NoneIsMade": "broken",
      "OverwriteTwo.NoneIsMadeOfTwo": "proved",
    });
    expect(
      overwriting.report.rules.find((rule) => rule.name === "Overwrite.NoneIsMade")?.trace,
    ).toContainEqual(expect.stringContaining('"from":"jar-1","to":"jar-1"'));
    // Each jar is checked for one fee: one named twice pays two.
    const charging = yield* check("Pairs", "Charging");
    expect(charging.rules).toEqual({ "Jar.NeverNegative": "broken" });
  }),
);

example("a rule of the model is proved through a decision on two instances", () =>
  Effect.gen(function* () {
    const tills = yield* check("Till", "Tills");
    expect(tills.rules).toEqual({
      HoldsWhatWasStocked: "proved",
      "Till.NeverNegative": "proved",
      "Move.MoneyIsConserved": "proved",
    });
    const leaky = yield* check("Till", "Leaky");
    expect(leaky.rules).toEqual({
      HoldsWhatWasStocked: "broken",
      "Till.NeverNegative": "proved",
      "Skim.MoneyIsConserved": "broken",
    });
  }),
);

example("a sum over every instance is proved however it is written, and no other fold is", () =>
  Effect.gen(function* () {
    expect((yield* check("Pairs", "Counting")).rules).toEqual({
      MappedIsReduced: "proved",
      TakenAwayIsLess: "proved",
      FilledIsHeld: "proved",
      NoneHoldsMany: "broken",
      TheLastIsAllThereIs: "broken",
      DoublingIsNoSum: "broken",
      "Jar.NeverNegative": "proved",
      "Pour.NoneIsLost": "proved",
    });
  }),
);

example("a decision a policy sends is run", () =>
  Effect.gen(function* () {
    const { rules, steps } = yield* check("Pairs", "Tipping");
    expect(rules["TheSharedJarIsEmpty"]).toBe("broken");
    expect(steps("TheSharedJarIsEmpty")).toEqual(["Fill", "↳ Tip"]);
  }),
);

example("a policy takes the events of one key in turn, and of two keys at once", () =>
  Effect.gen(function* () {
    // Two who ask for one room: under the room's key the second waits for the first.
    expect((yield* check("Turns", "Doored")).rules).toEqual({ ARoomIsTakenOnce: "checked" });
    // Under a key each, both look before either takes, at the room or at a view of it.
    expect((yield* check("Turns", "Gapped")).rules).toEqual({ ARoomIsTakenOnce: "broken" });
    expect((yield* check("Turns", "Looked")).rules).toEqual({ ARoomIsTakenOnce: "broken" });
    // Two policies under one key do not wait for each other.
    expect((yield* check("Turns", "TwoDoors")).rules).toEqual({ ARoomIsTakenOnce: "broken" });
  }),
);

example("a policy takes what one instance recorded in order, unless its keys part it", () =>
  Effect.gen(function* () {
    expect((yield* check("Turns", "InOrder")).rules).toEqual({ NoCardComesBack: "checked" });
    expect((yield* check("Turns", "OutOfOrder")).rules).toEqual({ NoCardComesBack: "broken" });
  }),
);

example("a policy that hears from several aggregates is run for each", () =>
  Effect.gen(function* () {
    const { rules } = yield* check("Turns", "Echoed");
    expect(rules).toEqual({ NoRoomIsTaken: "broken" });
  }),
);

example("an event comes once, or again: a policy that reads can do something else then", () =>
  Effect.gen(function* () {
    const { rules, steps } = yield* check("Turns", "Switched");
    expect(rules).toEqual({ NoLampIsLeftLit: "broken", NoRoomIsDark: "broken" });
    expect(steps("NoLampIsLeftLit")).toEqual(["Ask", "↳ Switch reads Lamp", "↳ Switch"]);
    expect(steps("NoRoomIsDark")).toContain("↳ Switch, handling its event again");
    const once = yield* check("Turns", "Switched", { depth: 1, faults: { redeliver: false } });
    expect(once.rules).toEqual({ NoLampIsLeftLit: "broken", NoRoomIsDark: "checked" });
  }),
);

example("a view is given what two instances recorded in either order", () =>
  Effect.gen(function* () {
    const { rules, steps } = yield* check("Arrivals", "Evacuation");
    expect(rules).toMatchObject({
      AnAlarmIsWhatTheSignSays: "broken",
      ClosedIsWhatTheSignSays: "broken",
    });
    // One decision recorded both: only which the sign hears of first is different.
    expect([steps("AnAlarmIsWhatTheSignSays"), steps("ClosedIsWhatTheSignSays")]).toContainEqual([
      "EvacuateShop",
      "⇄ Sign hears of Closed before Raised",
    ]);
    // What makes the same of both orders is proved, and so is what hears of one instance.
    const street = yield* check("Arrivals", "Street");
    expect(street.rules).toMatchObject({
      TheBoardSaysWhichAreOpen: "proved",
      TheDoorSaysWhichAreOpen: "proved",
    });
    // Each instance's own order is kept.
    const halls = yield* check("Arrivals", "Halls");
    expect(halls.rules).toEqual({
      TheLastIsATock: "checked",
      TheHallHearsNoClockItHasNot: "checked",
    });
  }),
);

example("what a view tells on its way to the same end is not proved of one order", () =>
  Effect.gen(function* () {
    const { rules, steps } = yield* check("Arrivals", "Drills");
    expect(rules).toEqual({
      TheBellCounts: "proved",
      TheHornIsNeverTheFirst: "broken",
      TheHornIsNeverTheSecond: "broken",
      NorIsItsChimeTheFirst: "broken",
      AChimeIsOfAHorn: "proved",
    });
    expect(steps("TheHornIsNeverTheFirst")).toEqual([
      "RunDrill",
      "⇄ Bell hears of Raised before Closed",
    ]);
    // Nothing is searched, so only a proof speaks: it does not say what is false.
    const alone = yield* check("Arrivals", "Drills", { depth: 0 });
    expect(alone.rules).toMatchObject({
      TheHornIsNeverTheFirst: "checked",
      NorIsItsChimeTheFirst: "checked",
    });
  }),
);

example("a view given its events in another order leaves the other views as they were", () =>
  Effect.gen(function* () {
    const { rules } = yield* check("Arrivals", "Square");
    expect(rules).toEqual({ EveryClockHasADial: "checked" });
  }),
);

example("one instance under two names is given its events in the order they were recorded", () =>
  Effect.gen(function* () {
    const { rules } = yield* check("Pairs", "Writing");
    expect(rules).toEqual({
      "Slate.CountsWhatIsWritten": "proved",
      "Write.TheLastWordStands": "proved",
      "Write.TheFirstWordStands": "broken",
    });
  }),
);

example("rules that cannot hold together do not prove each other", () =>
  Effect.gen(function* () {
    // Nothing is sent, so only a proof speaks: what it says has to be so.
    const { rules } = yield* check("Contrary", "Contrary", { depth: 0 });
    expect(rules).toEqual({
      EveryTowerIsCracked: "checked",
      NoTowerIsCracked: "proved",
      EveryTowerIsSilent: "checked",
    });
  }),
);

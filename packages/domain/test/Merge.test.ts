import * as Explore from "@alchemy.run/domain/Explore";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import { Booking, BookingApi } from "./fixtures/Booking.model.ts";
import { Chores, ChoresApi } from "./fixtures/Chore.model.ts";
import { Club, ClubApi } from "./fixtures/Club.model.ts";
import { Dials, DialsApi, Switches, SwitchesApi } from "./fixtures/Dial.model.ts";
import { Gates, GatesApi } from "./fixtures/Gate.model.ts";
import { Kiosk, KioskApi } from "./fixtures/Kiosk.model.ts";
import { Ladder, LadderApi } from "./fixtures/Ladder.model.ts";
import { Mall, MallApi } from "./fixtures/Mall.model.ts";
import { Ropes, RopesApi } from "./fixtures/Rope.model.ts";
import { Roster, RosterApi } from "./fixtures/Roster.model.ts";
import { Safe, SafeApi } from "./fixtures/Safe.model.ts";
import { Shop, ShopApi } from "./fixtures/Shop.model.ts";
import { Tally, TallyApi } from "./fixtures/Tally.model.ts";
import { Tickets, TicketsApi } from "./fixtures/Ticket.model.ts";
import { Tills, TillsApi } from "./fixtures/Till.model.ts";

// Two sequences of as many commands that leave the same model are followed by
// the same things, so only the first is run further. Nothing a search finds
// may depend on that: each model here is searched both ways.

const explore = (model: Model.Any, api: Api.Any, file: string, depth: number, merge: boolean) =>
  Explore.report(model, {
    source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
    apis: [api],
    depth,
    merge,
  });

/** What a search found, without the values the solver happened to pick. */
const found = (report: Explore.ModelReport) => ({
  complete: report.complete,
  invariants: report.invariants.map((rule) => [rule.aggregate, rule.name, rule.broken?.length]),
  rules: report.rules.map((rule) => [rule.name, rule.broken?.length]),
  eventually: report.eventually.map((rule) => [rule.name, rule.broken?.length]),
  sometimes: report.sometimes.map((rule) => [rule.name, rule.reached?.length]),
  outcomes: report.outcomes.map((outcome) => [
    outcome.aggregate,
    outcome.command,
    outcome.kind,
    outcome.tag,
    outcome.story?.length,
  ]),
  reached: report.reached.map((state) => [state.aggregate, state.tag, state.story?.length]),
  endings: report.endings.map((ending) => [ending.saga, ending.ending, ending.story?.length]),
  failures: report.failures.map((failure) => [failure.policy, failure.tag]),
  followed: report.followed,
  idle: report.idle,
  systems: report.systems,
  repeated: report.repeated,
  sagas: report.sagas,
  unstarted: report.unstarted,
  unread: report.unread.length,
  disagreements: report.disagreements,
});

const models: ReadonlyArray<readonly [Model.Any, Api.Any, string, number]> = [
  [Ladder, LadderApi, "Ladder", 6],
  [Tally, TallyApi, "Tally", 3],
  [Tickets, TicketsApi, "Ticket", 3],
  [Booking, BookingApi, "Booking", 3],
  [Chores, ChoresApi, "Chore", 4],
  [Club, ClubApi, "Club", 5],
  [Dials, DialsApi, "Dial", 5],
  [Switches, SwitchesApi, "Dial", 4],
  [Gates, GatesApi, "Gate", 3],
  [Kiosk, KioskApi, "Kiosk", 6],
  [Mall, MallApi, "Mall", 4],
  [Ropes, RopesApi, "Rope", 5],
  [Roster, RosterApi, "Roster", 6],
  [Safe, SafeApi, "Safe", 4],
  [Shop, ShopApi, "Shop", 3],
  [Tills, TillsApi, "Till", 4],
];

it.effect(
  "a search that merges sequences finds what one that runs every sequence finds",
  () =>
    Effect.gen(function* () {
      let merged = 0;
      for (const [model, api, file, depth] of models) {
        const every = yield* explore(model, api, file, depth, false);
        const some = yield* explore(model, api, file, depth, true);
        expect(every.merged, file).toBe(0);
        expect(found(some), file).toEqual(found(every));
        expect(some.sequences, file).toBeLessThanOrEqual(every.sequences);
        merged += some.merged;
      }
      expect(merged).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

it.effect(
  "a rule five commands break is found among far fewer sequences",
  () =>
    Effect.gen(function* () {
      const every = yield* explore(Ladder, LadderApi, "Ladder", 7, false);
      const some = yield* explore(Ladder, LadderApi, "Ladder", 7, true);
      expect(every.rules[0]?.broken).toHaveLength(5);
      expect(some.rules[0]?.broken).toHaveLength(5);
      // Climbing then resting leaves a climber where resting then climbing does.
      expect(some.sequences * 2).toBeLessThan(every.sequences);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule that reads the events late still tells apart the sequences only they tell apart",
  () =>
    Effect.gen(function* () {
      // Slack, then three pulls. Pulling then slacking leaves the same state as slacking
      // then pulling, and the rule reads the events only once a rope has three pulls.
      const some = yield* explore(Ropes, RopesApi, "Rope", 4, true);
      expect(some.rules[0]?.broken).toHaveLength(4);
      expect(some.merged).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "sequences that differ only in events no rule reads are one",
  () =>
    Effect.gen(function* () {
      const every = yield* explore(Ladder, LadderApi, "Ladder", 8, false);
      const some = yield* explore(Ladder, LadderApi, "Ladder", 8, true);
      expect(some.rules[0]?.broken).toHaveLength(5);
      // A climber is its rung and how many commands it took: not which came first.
      expect(some.sequences * 10).toBeLessThan(every.sequences);
      // The report says how many it did not run further, and nothing of them when it ran all.
      expect(Explore.render(some)).toContain(
        `${some.merged.toLocaleString("en-US")} not run further: each left the model as an earlier one did`,
      );
      expect(Explore.render(every)).not.toContain("not run further");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "two sequences the clock tells apart are two",
  () =>
    Effect.gen(function* () {
      // Armed late and armed early leave the same state, and the gate fires only after the second.
      const some = yield* explore(Gates, GatesApi, "Gate", 2, true);
      expect(some.rules[0]?.broken).toHaveLength(2);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a search that runs out of new models has run the sequences of any length",
  () =>
    Effect.gen(function* () {
      // Two switches, each on or off: four models, however many flips.
      const some = yield* explore(Switches, SwitchesApi, "Dial", 50, true);
      expect(some.exhausted).toBe(true);
      expect(some.complete).toBe(50);
      expect(some.sequences).toBeLessThan(40);
      expect(some.rules[0]?.broken).toBeUndefined();
      expect(Explore.render(some)).toContain(
        "every sequence of any number of commands, on up to 2 of each aggregate",
      );
      // Run without merging, it stops where it was told to.
      const every = yield* explore(Switches, SwitchesApi, "Dial", 4, false);
      expect(every.exhausted).toBe(false);
      expect(Explore.render(every)).toContain("every sequence of up to 4 commands");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a search stopped by its depth does not say it ran them all",
  () =>
    Effect.gen(function* () {
      // A climber's rung grows with every climb: there is always a model not seen yet.
      const some = yield* explore(Ladder, LadderApi, "Ladder", 4, true);
      expect(some.exhausted).toBe(false);
      expect(some.complete).toBe(4);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "instances the same but for how many events they hold are two, once code reads that",
  () =>
    Effect.gen(function* () {
      // Three turns leave the dial as one does, and the fourth sticks.
      const some = yield* explore(Dials, DialsApi, "Dial", 5, true);
      expect(some.rules[0]?.broken).toHaveLength(4);
      expect(some.exhausted).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a search that ran them all samples no longer ones",
  () =>
    Effect.gen(function* () {
      const walks = { count: 20, length: 8, seed: 1 };
      const source = new URL("./fixtures/Dial.model.ts", import.meta.url);
      const all = yield* Explore.report(Switches, { source, apis: [SwitchesApi], depth: 6, walks });
      expect(all.exhausted).toBe(true);
      expect(all.walks.count).toBe(0);
      // Stopped by its depth, it goes on to sample.
      const some = yield* Explore.report(Switches, {
        source,
        apis: [SwitchesApi],
        depth: 1,
        walks,
      });
      expect(some.exhausted).toBe(false);
      expect(some.walks.count).toBe(20);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

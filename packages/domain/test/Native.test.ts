import type * as Api from "@alchemy.run/domain/Api";
import type * as Model from "@alchemy.run/domain/Model";
import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { Board, BoardApi } from "./fixtures/Board.model.ts";
import { Booking, BookingApi } from "./fixtures/Booking.model.ts";
import { Booth, BoothApi } from "./fixtures/Booth.model.ts";
import { Rewrites, RewritesApi, Spares, SparesApi } from "./fixtures/Card.decision.ts";
import {
  Careless,
  CarelessApi,
  Club,
  ClubApi,
  Park,
  ParkApi,
  Vague,
  VagueApi,
} from "./fixtures/Club.model.ts";
import { Depots, DepotsApi } from "./fixtures/Depot.model.ts";
import { Emptied, EmptiedApi } from "./fixtures/Emptied.model.ts";
import {
  Errands,
  ErrandsApi,
  Handed,
  HandedApi,
  Stalled,
  StalledApi,
} from "./fixtures/Errands.model.ts";
import { Fleet, FleetApi } from "./fixtures/Fleet.model.ts";
import { Foyer, FoyerApi } from "./fixtures/Foyer.model.ts";
import { Pantry, PantryApi } from "./fixtures/Jar.model.ts";
import { Kiosk, KioskApi, Shut, ShutApi } from "./fixtures/Kiosk.model.ts";
import { Kitty, KittyApi } from "./fixtures/Kitty.model.ts";
import { Levers, LeversApi } from "./fixtures/Lever.model.ts";
import { Mall, MallApi } from "./fixtures/Mall.model.ts";
import { Meters, MetersApi } from "./fixtures/Meter.model.ts";
import * as Pantries from "./fixtures/Pantry.model.ts";
import { Redo, RedoApi } from "./fixtures/Redo.model.ts";
import * as Remits from "./fixtures/Remit.model.ts";
import { Rush, RushApi } from "./fixtures/Rush.model.ts";
import { Generous, Mirrored, MirroredApi, Safe, SafeApi } from "./fixtures/Safe.model.ts";
import { Scale, ScaleApi } from "./fixtures/Scale.model.ts";
import { Risk, Shop, ShopApi } from "./fixtures/Shop.model.ts";
import { RaisingApi, Slips, SlipsApi } from "./fixtures/Slips.model.ts";
import { Split, SplitApi } from "./fixtures/Split.model.ts";
import { Burgled, BurgledApi, Strongroom, StrongroomApi } from "./fixtures/Strongroom.model.ts";
import { Numbers, Tickets, TicketsApi } from "./fixtures/Ticket.model.ts";
import { Theatre, TheatreApi } from "./fixtures/Usher.model.ts";
import {
  Forgetting,
  ForgettingApi,
  Tampering,
  TamperingApi,
  Vault,
  VaultApi,
} from "./fixtures/Vault.model.ts";

// The engine in `crates/symbolic`: it reads the model's file itself, and is started
// once with what only the loaded model knows.

const scope = { ids: ["a", "b"], numbers: [1, 2, 60] };

// Every check here takes whole numbers as exact (`exact: true`): these models take any
// whole number, and what is held to here is each way of proving. What is not proved
// without it is held to in NativeUnproved and NativeCorpus.

it.effect(
  "the native engine reaches every model three commands leave, and breaks no rule that holds",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Kitty, {
        exact: true,
        source: new URL("./fixtures/Kitty.model.ts", import.meta.url),
        apis: [KittyApi],
        depth: 3,
        scope,
        // What the search finds, by itself.
        proofs: false,
      });
      expect(report.complete).toBe(true);
      expect(report.unread ?? []).toEqual([]);
      expect(report.states).toBeGreaterThan(100);
      expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["PurseNeverOverdrawn", "checked"],
        ["PurseClosedEmpty", "checked"],
        ["PurseHoldsWhatCameIn", "checked"],
        ["PurseClosedCount", "checked"],
        ["PurseDrawsNoMoreThanFills", "checked"],
      ]);
    }),
  60_000,
);

it.effect(
  "it lands a caller's command between the two a policy sends",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Rush, {
        exact: true,
        source: new URL("./fixtures/Rush.model.ts", import.meta.url),
        apis: [RushApi],
        depth: 3,
        scope,
        proofs: false,
        // Every event handled once, so that the shortest way to each rule is the one below.
        faults: { redeliver: false },
      });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      // A caller finishes the order before the policy has drawn for it.
      expect(rules.OrderDoneWasDrawn).toMatchObject({ standing: "broken" });
      expect(rules.OrderDoneWasDrawn!.trace!.map((step) => step.split(" ")[0])).toEqual([
        "AskOrder",
        "",
        "FinishOrder",
        "",
      ]);
      // A caller hurries the order after it is asked and before the policy finishes it.
      expect(rules.NoOrderDoneInAHurry).toMatchObject({ standing: "broken" });
      // What every command keeps is kept wherever anything lands.
      expect(rules.DepotNeverOverdrawn).toMatchObject({ standing: "checked" });
      expect(rules.DepotHoldsWhatCameIn).toMatchObject({ standing: "checked" });
    }),
  60_000,
);

it.effect(
  "two commands are too few for a hurry to land in between",
  () =>
    Effect.gen(function* () {
      // The depot has to be opened, the order asked, and then hurried.
      const report = yield* Native.check(Rush, {
        exact: true,
        source: new URL("./fixtures/Rush.model.ts", import.meta.url),
        apis: [RushApi],
        depth: 2,
        scope,
      });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      expect(rules.NoOrderDoneInAHurry).toMatchObject({ standing: "checked" });
    }),
  60_000,
);

it.effect(
  "an engine nobody built is refused by name",
  () =>
    Effect.gen(function* () {
      const failed = yield* Native.check(Kitty, {
        exact: true,
        source: new URL("./fixtures/Kitty.model.ts", import.meta.url),
        apis: [KittyApi],
        engine: "abacus",
      }).pipe(Effect.flip);
      expect(failed.reason).toBe("no engine is named abacus: there is explicit, walk, tla");
    }),
  60_000,
);

it.effect(
  "it reads the files a model imports, and says which code it did not run",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Split, {
        exact: true,
        source: new URL("./fixtures/Split.model.ts", import.meta.url),
        apis: [SplitApi],
        depth: 2,
        scope,
        proofs: false,
      });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      // The purse is declared in another file: its commands ran.
      expect(rules.PurseNeverOverdrawn).toMatchObject({ standing: "checked" });
      expect(rules.NoPurseHoldsTwo).toMatchObject({ standing: "broken" });
      expect(rules.NoPurseHoldsTwo!.trace).toEqual([
        'OpenPurse {"_tag":"OpenPurse","amount":2,"id":"a"}',
      ]);
      // A rule that counts inside a `try` is not run, and the report says so: it is not passed off as kept.
      expect(rules.CountedWithALoop).toMatchObject({ standing: "skipped" });
      expect(report.unread).toEqual([
        "CountedWithALoop is a rule the engine does not run: Split.model.ts:15: a statement the engine does not run: TryStatement",
      ]);
    }),
  60_000,
);

it.effect(
  "a verification is the native engine, with its options as its own, and fails on a rule it breaks",
  () =>
    Effect.gen(function* () {
      // Two commands do not break it, so the search of two reports it as checked. Three do:
      // the depot is opened, the order asked, and hurried before the policy finishes it.
      const options = {
        source: new URL("./fixtures/Rush.model.ts", import.meta.url),
        apis: [RushApi],
        scope,
      };
      const hurried = (report: Verify.Report) =>
        report.rules.find((rule) => rule.name === "Rush.NoOrderDoneInAHurry")!;
      const shallow = yield* Verify.report(Rush, { ...options, depth: 2 });
      expect(hurried(shallow).standing).toBe("checked");
      const report = yield* Verify.report(Rush, { ...options, depth: 3 });
      expect(report.search.complete).toBe(true);
      expect(Verify.verified(report)).toBe(false);
      // Asked, then hurried while the policy has still to finish it.
      expect(hurried(report).standing).toBe("broken");
      expect(
        hurried(report)
          .trace.map((step) => step.trim().split(" ")[0])
          .join(" "),
      ).toMatch(/AskOrder .*HurryOrder .*↳$/);
      const text = Verify.render(report);
      expect(text).toContain(
        "Searched for the rest: every order of up to 3 commands and what reacts to them",
      );
      expect(text).toContain("  ✗ Rush.NoOrderDoneInAHurry: broken by");
      expect(text).toContain("  ✓ Rush.DepotNeverOverdrawn");
      const failed = yield* Verify.model(Rush, { ...options, depth: 3 }).pipe(Effect.flip);
      expect(failed._tag).toBe("NotVerified");
      // Nothing said of how far to go or what to try: the engine makes the values, finds
      // the file, and searches for what no proof settled until it has broken it.
      const open = yield* Verify.report(Rush, { apis: [RushApi] });
      expect(hurried(open).standing).toBe("broken");
      expect(open.search.depth).toBe("any");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "it looks at each rule an aggregate declares of itself, wherever one of its instances records",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Pantry, {
        exact: true,
        source: new URL("./fixtures/Jar.model.ts", import.meta.url),
        apis: [PantryApi],
        depth: 2,
        scope: { ids: ["a"], numbers: [1, 2] },
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.rules.map((rule) => [rule.name, rule.kind, rule.standing])).toEqual([
        ["Jar.NeverBelowNothing", "aggregate", "checked"],
        ["Jar.NeverOverThree", "aggregate", "broken"],
        ["Jar.NeverLosesAny", "transition", "checked"],
        ["Jar.ASealedJarKeepsWhatItHolds", "transition", "broken"],
        ["Jar.SealedOnce", "transition", "broken"],
      ]);
      const traces = Object.fromEntries(
        report.rules.map((rule) => [
          rule.name,
          (rule.trace ?? []).map((step) => step.split(" ")[0]),
        ]),
      );
      expect(traces["Jar.NeverOverThree"]).toEqual(["FillJar", "FillJar"]);
      expect(traces["Jar.ASealedJarKeepsWhatItHolds"]).toEqual(["SealJar", "FillJar"]);
      // The second seal leaves the jar as it was: a model reached before, by a step that breaks a rule.
      expect(traces["Jar.SealedOnce"]).toEqual(["SealJar", "SealJar"]);
    }),
  60_000,
);

const standings = (report: Native.Report) =>
  Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
const steps = (report: Native.Report, name: string) =>
  (report.rules.find((rule) => rule.name === name)?.trace ?? []).map(
    (step) => step.trim().split(" {")[0],
  );

it.effect(
  "it folds a view that routes one event to two keys, drops a key, and feeds a projection",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Fleet, {
        exact: true,
        source: new URL("./fixtures/Fleet.model.ts", import.meta.url),
        apis: [FleetApi],
        depth: 3,
        scope,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        // A move takes the van out of the garage it left and puts it in the one it came to.
        AGarageHoldsItsVans: "checked",
        // The garage a van left is dropped once it holds none.
        NoGarageIsKeptEmpty: "checked",
        // The projection reads what the view emits, under the view's key.
        AFullGarageWasNoticed: "checked",
        NoGarageHoldsTwo: "broken",
      });
      expect(steps(report, "NoGarageHoldsTwo")).toEqual(["ParkVan", "ParkVan"]);
    }),
  60_000,
);

it.effect(
  "it folds a view keyed by a value its events name, and a view of that view",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Mall, {
        exact: true,
        source: new URL("./fixtures/Mall.model.ts", import.meta.url),
        apis: [MallApi],
        depth: 3,
        scope,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        TakingsAreTheSales: "checked",
        AShopWithASaleHasTakings: "proved",
        BestIsAtLeastNow: "checked",
        EverySaleHasAReceipt: "proved",
        // A refund takes a shop's takings below its best.
        TakingsNeverFall: "broken",
      });
      expect(steps(report, "TakingsNeverFall")).toEqual(["Sell", "Refund"]);
    }),
  60_000,
);

it.effect(
  "a policy reacts to what a view emits, with each answer its external system can give",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Shop, {
        exact: true,
        source: new URL("./fixtures/Shop.model.ts", import.meta.url),
        apis: [ShopApi],
        externals: [Risk],
        depth: 2,
        scope: { ids: ["a"], numbers: [1, 100] },
      });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        OnlyBigOrdersAreHeld: "checked",
        SpendIsTheTotal: "proved",
        NoOrderIsBig: "broken",
        // The view says the order is big, the policy scores it, and the scorer says it is risky.
        NoOrderIsHeld: "broken",
      });
      // The scorer was asked, so the event coming again can end another way. It need not come.
      expect(steps(report, "NoOrderIsHeld")).toEqual(["Place", "↳ Review"]);
    }),
  60_000,
);

const faulty = (model: Model.Any, api: Api.Any, file: string, faults: boolean) =>
  Native.check(model, {
    exact: true,
    source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
    apis: [api],
    externals: [Numbers],
    depth: 1,
    scope,
    faults: { redeliver: faults, rerun: faults },
  });

it.effect(
  "an event delivered twice is handled twice, and only the kernel's command ids make that safe",
  () =>
    Effect.gen(function* () {
      const once = yield* faulty(Tickets, TicketsApi, "Ticket", false);
      expect(standings(once)).toEqual({ OneTicketPerSeat: "checked" });
      // The ticket's id comes from outside: handled again, the event asks for another
      // number, and the second command goes to an instance that never took the first.
      const twice = yield* faulty(Tickets, TicketsApi, "Ticket", true);
      expect(standings(twice)).toEqual({ OneTicketPerSeat: "broken" });
      expect(steps(twice, "OneTicketPerSeat")).toEqual([
        "BookSeat",
        "↳ Issue",
        "↳ Issue, handling its event again",
      ]);
    }),
  60_000,
);

it.effect(
  "a command an instance took is not run again when its event comes again",
  () =>
    Effect.gen(function* () {
      // One number to hand out: the second ticket is the first, which took its command.
      const report = yield* Native.check(Tickets, {
        exact: true,
        source: new URL("./fixtures/Ticket.model.ts", import.meta.url),
        apis: [TicketsApi],
        externals: [Numbers],
        depth: 1,
        scope: { ids: ["a"] },
      });
      expect(standings(report)).toEqual({ OneTicketPerSeat: "checked" });
    }),
  60_000,
);

it.effect(
  "a saga that stops after a step and before its result is kept runs the step again",
  () =>
    Effect.gen(function* () {
      const once = yield* faulty(Booking, BookingApi, "Booking", false);
      expect(standings(once)).toEqual({ OneTicketPerSeat: "checked" });
      const twice = yield* faulty(Booking, BookingApi, "Booking", true);
      expect(standings(twice)).toEqual({ OneTicketPerSeat: "broken" });
      expect(steps(twice, "OneTicketPerSeat")).toEqual([
        "BookSeat",
        "↳ StartTicketing",
        "↳ Ticketing, which stops before what its step gave is kept",
        "↳ Ticketing, running its step issue again",
        "↳ Ticketing",
      ]);
    }),
  60_000,
);

it.effect(
  "a saga's step written with the library's functions is searched as the plain one is",
  () =>
    Effect.gen(function* () {
      // `Effect.all`, `Effect.forEach`, `Effect.result`, `filterOrFail`, `catch`, options,
      // results, a list taken apart, and a stream run to its head.
      const once = yield* faulty(Booth, BoothApi, "Booth", false);
      expect(once.unread ?? []).toEqual([]);
      expect(standings(once)).toEqual({ OneTicketPerSeat: "checked" });
      const twice = yield* faulty(Booth, BoothApi, "Booth", true);
      expect(standings(twice)).toEqual({ OneTicketPerSeat: "broken" });
      expect(steps(twice, "OneTicketPerSeat")).toEqual([
        "BookSeat",
        "↳ StartStamping",
        "↳ Stamping, which stops before what its step gave is kept",
        "↳ Stamping, running its step issue again",
        "↳ Stamping",
      ]);
    }),
  60_000,
);

it.effect(
  "a policy reads a view, and what it read can be behind what two callers did",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Theatre, {
        exact: true,
        source: new URL("./fixtures/Usher.model.ts", import.meta.url),
        apis: [TheatreApi],
        depth: 2,
        scope: { ids: ["a", "b"], fields: { hall: ["h"] } },
      });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        NoGuestIsLeftWaiting: "checked",
        NoHallSeatsTwo: "broken",
        AHallThatHadGuestsSeatedOne: "broken",
      });
      // A platform gives the view each arrival a moment after it is recorded, and gives the
      // usher the same arrival by itself: the view catching up is a step of its own.
      // Both guests are counted before either is ushered: the usher reads two, twice.
      expect(steps(report, "AHallThatHadGuestsSeatedOne")).toEqual([
        "Arrive",
        "Arrive",
        "⟳ Doors catches up",
        "↳ Usher reads Doors",
        "↳ Usher",
        "↳ Usher reads Doors",
        "↳ Usher",
      ]);
      // And the other way: each usher runs before the view has caught up, reads a hall
      // nobody has come to, and seats. Two are seated in one hall.
      expect(steps(report, "NoHallSeatsTwo")).toEqual([
        "Arrive",
        "↳ Usher reads Doors",
        "↳ Usher",
        "Arrive",
        "↳ Usher reads Doors",
        "↳ Usher",
        "⟳ Doors catches up",
      ]);
      // Nothing is taken for granted of the view: it is as late as a platform lets it be.
      expect((report.assumed ?? []).filter((line) => line.includes("Doors"))).toEqual([]);
    }),
  60_000,
);

const metered = (times: ReadonlyArray<Duration.Input> | undefined) =>
  Native.check(Meters, {
    exact: true,
    source: new URL("./fixtures/Meter.model.ts", import.meta.url),
    apis: [MetersApi],
    depth: 2,
    scope: { ids: ["a"], numbers: [1, 2], ...(times === undefined ? {} : { times }) },
    // What the search finds, by itself.
    proofs: false,
  });

it.effect(
  "time passes between two commands, and a rule of a day is held against the next day",
  () =>
    Effect.gen(function* () {
      // Within one day, and within one hour of it, the meter never gives more than its cap.
      const within: ReadonlyArray<ReadonlyArray<Duration.Input>> = [
        ["0 millis"],
        ["0 millis", "1 hour"],
      ];
      for (const times of within)
        expect(standings(yield* metered(times))).toEqual({
          NeverOverTheCapInAll: "checked",
          "Meter.NeverOverTheCapInADay": "checked",
        });
      // A day on, what it gave starts again: it gives its cap twice.
      const report = yield* metered(undefined);
      expect(standings(report)).toEqual({
        NeverOverTheCapInAll: "broken",
        "Meter.NeverOverTheCapInADay": "checked",
      });
      expect(steps(report, "NeverOverTheCapInAll")).toEqual(["Use", "⏲ a day passes", "Use"]);
    }),
  60_000,
);

it.effect(
  "a relation is held of every choice of instances, in every model reached",
  () =>
    Effect.gen(function* () {
      const club = yield* Native.check(Club, {
        exact: true,
        source: new URL("./fixtures/Club.model.ts", import.meta.url),
        apis: [ClubApi],
        depth: 3,
        scope,
        proofs: false,
      });
      expect(club.rules.map((rule) => [rule.name, rule.kind, rule.standing])).toEqual([
        ["AMemberIsInTheirSeat", "relation", "checked"],
        ["ATakenSeatHasItsMember", "relation", "checked"],
      ]);
      // A seat is cleared and its member is not told: the member is seated in a free seat.
      const careless = yield* Native.check(Careless, {
        exact: true,
        source: new URL("./fixtures/Club.model.ts", import.meta.url),
        apis: [CarelessApi],
        depth: 3,
        scope,
      });
      expect(standings(careless)).toEqual({ AMemberIsInTheirSeat: "broken" });
      expect(steps(careless, "AMemberIsInTheirSeat")).toEqual(["JoinClub", "ClearSeat"]);
    }),
  60_000,
);

it.effect(
  "what a model says can happen is looked for, and what is found is shown",
  () =>
    Effect.gen(function* () {
      const kiosk = yield* Native.check(Kiosk, {
        exact: true,
        source: new URL("./fixtures/Kiosk.model.ts", import.meta.url),
        apis: [KioskApi],
        depth: 2,
        scope,
      });
      // The shelf is declared with a definition spread in from a constant.
      expect(kiosk.rules.map((rule) => [rule.name, rule.kind, rule.standing])).toEqual([
        ["SomethingIsSold", "sometimes", "reached"],
        ["Shelf.NeverBelowZero", "aggregate", "proved"],
      ]);
      expect(steps(kiosk, "SomethingIsSold")).toEqual(["Stock", "Sell"]);
      // One command is too few to stock a shelf and sell from it.
      const short = yield* Native.check(Kiosk, {
        exact: true,
        source: new URL("./fixtures/Kiosk.model.ts", import.meta.url),
        apis: [KioskApi],
        depth: 1,
        scope,
      });
      expect(standings(short).SomethingIsSold).toBe("unreached");
      // A kiosk that never sells reaches it in no number of commands.
      const shut = yield* Native.check(Shut, {
        exact: true,
        source: new URL("./fixtures/Kiosk.model.ts", import.meta.url),
        apis: [ShutApi],
        depth: 3,
        scope,
      });
      expect(standings(shut).SomethingIsSold).toBe("unreached");
    }),
  60_000,
);

it.effect(
  "the walk engine follows sequences longer than there is room to reach every one of",
  () =>
    Effect.gen(function* () {
      const jar = {
        source: new URL("./fixtures/Jar.model.ts", import.meta.url),
        apis: [PantryApi],
        scope: { ids: ["a"], numbers: [1] },
      };
      // Four fills of one overfill the jar: three commands do not get there.
      const every = yield* Native.check(Pantry, { exact: true, ...jar, depth: 3 });
      expect(every.engine).toBe("explicit");
      expect(standings(every)["Jar.NeverOverThree"]).toBe("checked");
      const walked = yield* Native.check(Pantry, {
        exact: true,
        ...jar,
        engine: "walk",
        depth: 12,
        walks: { count: 200, seed: 7 },
      });
      expect(walked.engine).toBe("walk");
      // A walk is never all there is.
      expect(walked.complete).toBe(false);
      expect(standings(walked)["Jar.NeverOverThree"]).toBe("broken");
      expect(steps(walked, "Jar.NeverOverThree").filter((step) => step === "FillJar")).toHaveLength(
        4,
      );
      expect(standings(walked)["Jar.NeverBelowNothing"]).toBe("checked");
      // The same seed picks the same sequences.
      const again = yield* Native.check(Pantry, {
        exact: true,
        ...jar,
        engine: "walk",
        depth: 12,
        walks: { count: 200, seed: 7 },
      });
      expect(again.rules).toEqual(walked.rules);
    }),
  60_000,
);

it.effect(
  "with no most, it goes on until nothing new is reached, or says that it did not",
  () =>
    Effect.gen(function* () {
      // Two members and two seats run out of new models: the relations hold however many
      // commands callers send.
      const club = yield* Native.check(Club, {
        exact: true,
        source: new URL("./fixtures/Club.model.ts", import.meta.url),
        apis: [ClubApi],
        depth: "any",
        scope,
        proofs: false,
      });
      expect(club.depth).toBe("any");
      expect(club.complete).toBe(true);
      expect(standings(club)).toEqual({
        AMemberIsInTheirSeat: "checked",
        ATakenSeatHasItsMember: "checked",
      });
      // A jar that is filled for ever never runs out: the search stops at the most it holds.
      const jar = yield* Native.check(Pantry, {
        exact: true,
        source: new URL("./fixtures/Jar.model.ts", import.meta.url),
        apis: [PantryApi],
        depth: "any",
        scope: { ids: ["a"], numbers: [1] },
        limit: 200,
      });
      expect(jar.complete).toBe(false);
      expect(standings(jar)["Jar.NeverOverThree"]).toBe("broken");
    }),
  60_000,
);

// Proofs: a rule an aggregate declares of itself is held against every state and every
// command by a solver, not only against the models a search reaches. They need `z3`.

it.effect(
  "a rule every command keeps from any state is proved, not only checked",
  () =>
    Effect.gen(function* () {
      const vault = yield* Native.check(Vault, {
        exact: true,
        source: new URL("./fixtures/Vault.model.ts", import.meta.url),
        apis: [VaultApi],
        depth: 1,
        scope,
      });
      const standing = standings(vault);
      expect(standing["Coffer.NeverOverdrawn"]).toBe("proved");
      expect(standing["Coffer.CountsItsDeposits"]).toBe("proved");
      // With no solver, and no answers kept from a run that had one, nothing is proved: each
      // rule stands as the search left it.
      const without = yield* Native.check(Vault, {
        exact: true,
        source: new URL("./fixtures/Vault.model.ts", import.meta.url),
        apis: [VaultApi],
        depth: 1,
        scope,
        solver: "/no/such/solver",
        cache: false,
      });
      expect(standings(without)["Coffer.NeverOverdrawn"]).toBe("checked");
      const off = yield* Native.check(Vault, {
        exact: true,
        source: new URL("./fixtures/Vault.model.ts", import.meta.url),
        apis: [VaultApi],
        depth: 1,
        scope,
        proofs: false,
      });
      expect(standings(off)["Coffer.NeverOverdrawn"]).toBe("checked");
    }),
  60_000,
);

it.effect(
  "a rule that holds on the values searched and not on every value is not proved",
  () =>
    Effect.gen(function* () {
      // Filled by one or two, a jar never goes below nothing, and the search says so. An
      // amount is any number: filled by less than nothing it does, and no proof is had.
      const report = yield* Native.check(Pantry, {
        exact: true,
        source: new URL("./fixtures/Jar.model.ts", import.meta.url),
        apis: [PantryApi],
        depth: 2,
        scope: { ids: ["a"], numbers: [1, 2] },
      });
      const standing = standings(report);
      expect(standing["Jar.NeverBelowNothing"]).toBe("checked");
      expect(standing["Jar.NeverLosesAny"]).toBe("checked");
    }),
  60_000,
);

it.effect(
  "a rule is not proved from another that is not kept",
  () =>
    Effect.gen(function* () {
      // One command breaks neither: it takes a trip and then a pull to go below nothing.
      const report = yield* Native.check(Levers, {
        exact: true,
        source: new URL("./fixtures/Lever.model.ts", import.meta.url),
        apis: [LeversApi],
        depth: 1,
        scope: { ids: ["a"], numbers: [1] },
      });
      expect(standings(report)).toEqual({
        "Lever.NeverTripped": "broken",
        // Every command keeps it from a state where the catch is not tripped. The catch
        // can be tripped, so that is no state to start a proof from.
        "Lever.NeverBelowNothing": "checked",
        "Lever.NeverRaisedByLessThanNothing": "proved",
        "Lever.WhatWasRaisedStays": "proved",
      });
      const further = yield* Native.check(Levers, {
        exact: true,
        source: new URL("./fixtures/Lever.model.ts", import.meta.url),
        apis: [LeversApi],
        depth: 2,
        scope: { ids: ["a"], numbers: [1] },
      });
      expect(standings(further)["Lever.NeverBelowNothing"]).toBe("broken");
    }),
  60_000,
);

it.effect(
  "what a decision declares of each change it makes is proved, across the instances it records on",
  () =>
    Effect.gen(function* () {
      const scale = {
        source: new URL("./fixtures/Scale.model.ts", import.meta.url),
        apis: [ScaleApi],
        depth: 2,
      };
      // On weights of one and two the right pan is never loaded, and the search says so.
      // A weight is any whole number above nothing: over fifty it is, and no proof is had.
      const light = yield* Native.check(Scale, {
        exact: true,
        ...scale,
        scope: { ids: ["a"], numbers: [1, 2] },
      });
      expect(light.unread ?? []).toEqual([]);
      expect(standings(light)).toEqual({
        // A sum over two aggregates one decision records on together.
        ThePansHoldWhatWasLoaded: "proved",
        TheRightPansHoldNothing: "checked",
        "Loading.TheWholeWeightGoesOn": "proved",
        "Loading.TheRightPanIsLeftAlone": "checked",
      });
      const heavy = yield* Native.check(Scale, {
        exact: true,
        ...scale,
        scope: { ids: ["a"], numbers: [60] },
      });
      expect(standings(heavy)).toEqual({
        ThePansHoldWhatWasLoaded: "proved",
        TheRightPansHoldNothing: "broken",
        "Loading.TheWholeWeightGoesOn": "proved",
        "Loading.TheRightPanIsLeftAlone": "broken",
      });
    }),
  60_000,
);

it.effect(
  "what an aggregate declares is held against the decisions that record on it",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Board, {
        exact: true,
        source: new URL("./fixtures/Board.model.ts", import.meta.url),
        apis: [BoardApi],
        depth: 2,
        scope,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        // One writer, a decision, and it keeps both: proved of every state and every command.
        "Tally.NeverOverThree": "proved",
        "Tally.OnlyGoesUp": "proved",
        // A second writer writes over the first: the decision breaks what the card declares.
        "Card.ACardKeepsItsAuthor": "broken",
      });
      expect(steps(report, "Card.ACardKeepsItsAuthor")).toEqual(["WriteCard", "WriteCard"]);
      // One command does not write over anything, and still nothing is proved of the card.
      const one = yield* Native.check(Board, {
        exact: true,
        source: new URL("./fixtures/Board.model.ts", import.meta.url),
        apis: [BoardApi],
        depth: 1,
        scope,
      });
      expect(standings(one)["Card.ACardKeepsItsAuthor"]).toBe("checked");
    }),
  60_000,
);

// https://github.com/alchemy-run/alchemy/issues/3858: an id `keyOf` builds from two fields of
// the command. The engine has to read the card the real `keyOf` names, not one id for all.

const cards = new URL("./fixtures/Card.decision.ts", import.meta.url);

it.effect(
  "a decision that keys a card by two fields of the command is proved where it keeps the rule",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Rewrites, {
        exact: true,
        source: cards,
        apis: [RewritesApi],
        depth: 2,
        scope,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({ "Card.ACardKeepsItsAuthor": "proved" });
    }),
  60_000,
);

it.effect(
  "a decision that reads two cards by ids it builds breaks the rule on the one it writes",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Spares, {
        exact: true,
        source: cards,
        apis: [SparesApi],
        depth: 2,
        scope,
      });
      expect(report.unread ?? []).toEqual([]);
      const rule = report.rules.find((one) => one.name === "Card.ACardKeepsItsAuthor")!;
      expect(rule.standing).toBe("broken");
      // Both commands name the same board and card, so both land on the one card the real
      // `keyOf` builds: written by one author, then written over by another.
      const sent = rule.trace!.map((step) => JSON.parse(step.slice(step.indexOf("{"))));
      expect(sent).toEqual([
        { _tag: "WriteCard", boardId: "a", cardId: "a", by: "a" },
        { _tag: "WriteCard", boardId: "a", cardId: "a", by: "b" },
      ]);
    }),
  60_000,
);

it.effect(
  "a rule of the model that says one thing of every instance's state is proved as the aggregate's own",
  () =>
    Effect.gen(function* () {
      const kitty = yield* Native.check(Kitty, {
        exact: true,
        source: new URL("./fixtures/Kitty.model.ts", import.meta.url),
        apis: [KittyApi],
        depth: 1,
        scope,
      });
      expect(standings(kitty)).toEqual({
        // `m.Purse.every((each) => ...each.state...)`: every command keeps it from any state.
        PurseNeverOverdrawn: "proved",
        PurseClosedEmpty: "proved",
        // A sum and a count over every instance and what each recorded. A command changes
        // one purse: what every other comes to is the same before and after, and cancels.
        PurseHoldsWhatCameIn: "proved",
        PurseClosedCount: "proved",
        // What was drawn is no more than what came in, because what every other purse holds
        // comes to no less than nothing: each is proved to hold no less, so their sum is.
        PurseDrawsNoMoreThanFills: "proved",
      });
      // It says one thing of every state, and a command breaks it: found, and not proved.
      const split = yield* Native.check(Split, {
        exact: true,
        source: new URL("./fixtures/Split.model.ts", import.meta.url),
        apis: [SplitApi],
        depth: 2,
        scope,
      });
      expect(standings(split).NoPurseHoldsTwo).toBe("broken");
      expect(standings(split).PurseNeverOverdrawn).toBe("proved");
      // One and sixty are the amounts tried: no purse comes to hold two, and none is proved not to.
      const unseen = yield* Native.check(Split, {
        exact: true,
        source: new URL("./fixtures/Split.model.ts", import.meta.url),
        apis: [SplitApi],
        depth: 1,
        scope: { ids: ["a"], numbers: [1, 60] },
      });
      expect(standings(unseen).NoPurseHoldsTwo).toBe("checked");
    }),
  60_000,
);

it.effect(
  "a relation is proved where every decision that records on either side keeps it",
  () =>
    Effect.gen(function* () {
      const club = (model: Model.Any, api: Api.Any) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Club.model.ts", import.meta.url),
          apis: [api],
          depth: 1,
          scope,
        });
      // Each side says the same, and together they prove themselves: of every member and
      // every seat, whichever of them a decision records on.
      expect(standings(yield* club(Club, ClubApi))).toEqual({
        AMemberIsInTheirSeat: "proved",
        ATakenSeatHasItsMember: "proved",
      });
      // Too weak to prove itself: two members who both say they hold one seat are not ruled out.
      expect(standings(yield* club(Vague, VagueApi))).toEqual({
        ASeatedMembersSeatIsTaken: "checked",
      });
      // One command does not break it, and a decision that clears a seat does not keep it.
      expect(standings(yield* club(Careless, CarelessApi))).toEqual({
        AMemberIsInTheirSeat: "checked",
      });
    }),
  60_000,
);

it.effect(
  "a rule of a day is proved for every time, whatever day each falls on",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Meters, {
        exact: true,
        source: new URL("./fixtures/Meter.model.ts", import.meta.url),
        apis: [MetersApi],
        depth: 1,
        scope: { ids: ["a"], numbers: [1, 2] },
      });
      // The handler reads the day off the clock: the proof takes the day of a time as some
      // one text, and the cap holds whichever it is.
      expect(standings(report)["Meter.NeverOverTheCapInADay"]).toBe("proved");
    }),
  60_000,
);

it.effect(
  "a rewrite is one more writer: what it can change of a state has to keep the aggregate's rules",
  () =>
    Effect.gen(function* () {
      const coffer = (model: Model.Any, api: Api.Any) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Vault.model.ts", import.meta.url),
          apis: [api],
          depth: 1,
          scope: { ids: ["a"], numbers: [1] },
        }).pipe(
          Effect.map((report) => ({
            NeverOverdrawn: standings(report)["Coffer.NeverOverdrawn"],
            CountsItsDeposits: standings(report)["Coffer.CountsItsDeposits"],
          })),
        );
      // It changes who a coffer belongs to, and no rule reads that.
      expect(yield* coffer(Forgetting, ForgettingApi)).toEqual({
        NeverOverdrawn: "proved",
        CountsItsDeposits: "proved",
      });
      // Deposits taken away leave a balance a withdrawal already drew on: nothing is proved
      // of what a coffer holds, though one command does not break it. How many there were is
      // never less than none, whichever are taken away.
      expect(yield* coffer(Tampering, TamperingApi)).toEqual({
        NeverOverdrawn: "checked",
        CountsItsDeposits: "proved",
      });
    }),
  60_000,
);

it.effect(
  "a sum over every instance is not proved where a command leaves the two sides apart",
  () =>
    Effect.gen(function* () {
      // Finished without having drawn, an order counts as done and nothing was drawn for it:
      // found by the search, and no proof is had of it at any depth.
      const rush = (depth: number) =>
        Native.check(Rush, {
          exact: true,
          source: new URL("./fixtures/Rush.model.ts", import.meta.url),
          apis: [RushApi],
          depth,
          scope,
        }).pipe(Effect.map(standings));
      const shallow = yield* rush(1);
      expect(shallow.OrderDoneIsWhatWasDrawn).toBe("checked");
      expect(shallow.DepotHoldsWhatCameIn).toBe("proved");
      expect((yield* rush(3)).OrderDoneIsWhatWasDrawn).toBe("broken");
    }),
  60_000,
);

it.effect(
  "a compaction is one more writer: what its events come to has to keep the aggregate's rules",
  () =>
    Effect.gen(function* () {
      const coffer = (model: Model.Any) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Safe.model.ts", import.meta.url),
          apis: [SafeApi],
          depth: 1,
          scope: { ids: ["a"], numbers: [1] },
        }).pipe(Effect.map(standings));
      // A roll-up that carries the whole state, and a rewrite that changes only an owner.
      expect(yield* coffer(Safe)).toEqual({
        "Coffer.NeverOverdrawn": "proved",
        "Coffer.CountsItsDeposits": "proved",
      });
      // Deposits doubled leave a balance that is at least what it was, and as many of them.
      expect(yield* coffer(Generous)).toEqual({
        "Coffer.NeverOverdrawn": "proved",
        "Coffer.CountsItsDeposits": "proved",
      });
    }),
  60_000,
);

it.effect(
  "a rule of one kind of state is proved through the kind that comes before it",
  () =>
    Effect.gen(function* () {
      // A done ticket asked for something because an asked one did, and nobody wrote that
      // down: the same rule, said of an asked ticket, is tried beside it and kept.
      const report = yield* Native.check(Redo, {
        exact: true,
        source: new URL("./fixtures/Redo.model.ts", import.meta.url),
        apis: [RedoApi],
        depth: 1,
        scope,
      });
      const standing = standings(report);
      expect(standing.TicketDoneAsksSomething).toBe("proved");
      // No ticket ends more often than it was asked. It holds of all tickets because it
      // holds of each alone, and of each because an asked one has room for one more ending.
      expect(standing.TicketEndsOnce).toBe("proved");
      // What the tickets finished is what the vats drew only once a saga has run: no one
      // ticket and no one vat keeps it alone. It is proved of a ticket asked, its draw and
      // its ending taken as one step.
      expect(standing.TicketDoneIsWhatWasDrawn).toBe("proved");
      // No rule nobody declared is reported.
      expect(report.rules.map((rule) => rule.name).filter((name) => name.includes(" of "))).toEqual(
        [],
      );
    }),
  60_000,
);

/** A TLA+ checker to hand models to: `warpspec`, or `everystate`, by its program. */
const CHECKER = process.env.TLA_CHECKER ?? process.env.WARPSPEC;

// The `tla` engine writes a model out as TLA+ and hands it to a checker. The checker is
// not part of this repository: the tests that run it need `TLA_CHECKER` or `WARPSPEC` to
// say where one is.

it.effect(
  "the tla engine says what it leaves out, and reports nothing of a rule it did not check",
  () =>
    Effect.gen(function* () {
      // A state with a field that can be null is not written out: every rule stands skipped.
      const theatre = yield* Native.check(Theatre, {
        exact: true,
        source: new URL("./fixtures/Usher.model.ts", import.meta.url),
        apis: [TheatreApi],
        engine: "tla",
        depth: 2,
        scope,
      });
      expect(theatre.engine).toBe("tla");
      expect(new Set(theatre.rules.map((rule) => rule.standing))).toEqual(new Set(["skipped"]));
      expect(theatre.unread).toEqual(["Guest holds a state the tla engine does not write out"]);
      // With no checker to hand the model to, nothing is checked, and it says so.
      const jar = yield* Native.check(Pantry, {
        exact: true,
        source: new URL("./fixtures/Jar.model.ts", import.meta.url),
        apis: [PantryApi],
        engine: "tla",
        checker: "/no/such/checker",
        depth: 2,
        scope: { ids: ["a"], numbers: [1, 2] },
      });
      expect(new Set(jar.rules.map((rule) => rule.standing))).toEqual(new Set(["skipped"]));
      expect(jar.unread?.[0]).toContain("/no/such/checker could not be started");
    }),
  60_000,
);

it.effect.skipIf(!CHECKER)(
  "the tla engine finds what the built-in search finds, by the same commands",
  () =>
    Effect.gen(function* () {
      const checked = (engine: "tla" | "explicit", model: Model.Any, api: Api.Any, file: string) =>
        Native.check(model, {
          exact: true,
          source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
          apis: [api],
          engine,
          checker: CHECKER!,
          proofs: false,
          depth: 3,
          scope: { ids: ["a"], numbers: [1, 2] },
        });
      for (const [model, api, file] of [
        [Pantry, PantryApi, "Jar"],
        [Levers, LeversApi, "Lever"],
        [Kitty, KittyApi, "Kitty"],
      ] as const) {
        const written = yield* checked("tla", model, api, file);
        const searched = yield* checked("explicit", model, api, file);
        expect(written.unread ?? []).toEqual([]);
        const looked = written.rules.filter((rule) => rule.standing !== "skipped");
        expect(looked.length).toBeGreaterThan(0);
        for (const rule of looked) {
          const other = searched.rules.find((one) => one.name === rule.name)!;
          expect([rule.name, rule.standing]).toEqual([rule.name, other.standing]);
          // The checker's trace is the same sequence of commands.
          expect((rule.trace ?? []).map((step) => step.split(" ")[0])).toEqual(
            (other.trace ?? []).map((step) => step.split(" ")[0]),
          );
        }
      }
      // A jar filled twice by two is over three: found by the checker, in two commands.
      const jar = yield* checked("tla", Pantry, PantryApi, "Jar");
      expect(standings(jar)["Jar.NeverOverThree"]).toBe("broken");
      expect(steps(jar, "Jar.NeverOverThree")).toEqual(["FillJar", "FillJar"]);
      // What an aggregate says of each change is a flag every action keeps or breaks.
      expect(standings(jar)["Jar.NeverLosesAny"]).toBe("checked");
      expect(standings(jar)["Jar.SealedOnce"]).toBe("broken");
      expect(steps(jar, "Jar.SealedOnce")).toEqual(["SealJar", "SealJar"]);
      // What a rule counts or adds up of what each instance recorded is a variable of its
      // own, which each action adds what it recorded to: a sum over every purse's events,
      // and a count of them, stand as the built-in search finds them.
      const kitty = yield* checked("tla", Kitty, KittyApi, "Kitty");
      const searchedKitty = yield* checked("explicit", Kitty, KittyApi, "Kitty");
      expect(standings(kitty)).toEqual(standings(searchedKitty));
      expect(Object.values(standings(kitty))).not.toContain("skipped");
      // A decision is one action over every instance it reads, taken where each is in a
      // state it decides on; and a relation is asked of every pair of instances, in every
      // state. Each club stands as the built-in search finds it, by the same commands.
      for (const [model, api] of [
        [Club, ClubApi],
        [Vague, VagueApi],
        [Careless, CarelessApi],
        [Park, ParkApi],
      ] as const) {
        const club = (engine: "tla" | "explicit") =>
          Native.check(model, {
            exact: true,
            source: new URL("./fixtures/Club.model.ts", import.meta.url),
            apis: [api],
            engine,
            checker: CHECKER!,
            proofs: false,
            depth: 3,
            scope: { ids: ["a", "b"] },
          });
        const written = yield* club("tla");
        const searched = yield* club("explicit");
        expect(written.unread ?? []).toEqual([]);
        expect(standings(written)).toEqual(standings(searched));
        for (const rule of written.rules) {
          expect((rule.trace ?? []).length).toBe(
            (searched.rules.find((one) => one.name === rule.name)?.trace ?? []).length,
          );
        }
      }
      const careless = yield* Native.check(Careless, {
        exact: true,
        source: new URL("./fixtures/Club.model.ts", import.meta.url),
        apis: [CarelessApi],
        engine: "tla",
        checker: CHECKER!,
        proofs: false,
        depth: 3,
        scope: { ids: ["a", "b"] },
      });
      expect(standings(careless)).toEqual({ AMemberIsInTheirSeat: "broken" });
      expect(steps(careless, "AMemberIsInTheirSeat")).toEqual(["JoinClub", "ClearSeat"]);
      // A view that folds aggregates is written out as a variable, from each of its keys
      // to what the key holds, and each action folds what it records into it. A rule of
      // the model that reads states and views is asked wherever nothing is left to react:
      // each stands as the built-in search finds it, by as many commands.
      for (const [model, api, file] of [
        [Pantries.Pantries, Pantries.PantriesApi, "Pantry"],
        [Pantries.Smudged, Pantries.SmudgedApi, "Pantry"],
        // A view of a view: what the first emits is folded into the second.
        [Pantries.Topped, Pantries.ToppedApi, "Pantry"],
        [Mirrored, MirroredApi, "Safe"],
      ] as const) {
        const viewed = (engine: "tla" | "explicit") =>
          Native.check(model, {
            exact: true,
            source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
            apis: [api],
            engine,
            checker: CHECKER!,
            proofs: false,
            rewrites: false,
            depth: 3,
            scope: { ids: ["a", "b"], numbers: [1, 2] },
          });
        const written = yield* viewed("tla");
        const searched = yield* viewed("explicit");
        expect(written.unread ?? []).toEqual([]);
        expect(standings(written)).toEqual(standings(searched));
        expect(Object.values(standings(written))).not.toContain("skipped");
        for (const rule of written.rules) {
          expect((rule.trace ?? []).length).toBe(
            (searched.rules.find((one) => one.name === rule.name)?.trace ?? []).length,
          );
        }
      }
      const smudged = yield* Native.check(Pantries.Smudged, {
        exact: true,
        source: new URL("./fixtures/Pantry.model.ts", import.meta.url),
        apis: [Pantries.SmudgedApi],
        engine: "tla",
        checker: CHECKER!,
        proofs: false,
        depth: 3,
        scope: { ids: ["a"], numbers: [1] },
      });
      expect(standings(smudged)).toEqual({
        ALabelSaysWhatItsTinHolds: "broken",
        TheStockroomHoldsEveryTin: "broken",
      });
      expect(steps(smudged, "ALabelSaysWhatItsTinHolds")).toEqual([
        "ShelveTin",
        "FillTin",
        "EmptyTin",
      ]);
      // A policy that reads a view reads it as its first command lands, which is when it
      // runs: each way through its handler is taken where what the view holds allows it.
      // Two patrons counted before either is seen to are both turned away, by the same
      // four steps the built-in search takes.
      const foyer = (engine: "tla" | "explicit") =>
        Native.check(Foyer, {
          exact: true,
          source: new URL("./fixtures/Foyer.model.ts", import.meta.url),
          apis: [FoyerApi],
          engine,
          checker: CHECKER!,
          proofs: false,
          depth: 3,
          scope: { ids: ["a", "b"], fields: { hall: ["h"] } },
        });
      const read = yield* foyer("tla");
      expect(read.unread ?? []).toEqual([]);
      // The module written out has the view hold every event when the attendant reads it,
      // and says so. The built-in search has the view catch up as a step of its own, and
      // finds the hall that seats two.
      expect(read.assumed).toEqual([
        expect.stringMatching(/^Turnstile holds every event recorded when Attendant reads it: /),
      ]);
      expect(standings(yield* foyer("explicit"))).toEqual({
        NoPatronIsLeftQueued: "checked",
        NoHallSeatsTwo: "broken",
        AHallThatHadPatronsSeatedOne: "broken",
      });
      expect(standings(read)).toEqual({
        NoPatronIsLeftQueued: "checked",
        NoHallSeatsTwo: "checked",
        AHallThatHadPatronsSeatedOne: "broken",
      });
      expect(steps(read, "AHallThatHadPatronsSeatedOne")).toEqual([
        "ComeIn",
        "ComeIn",
        "↳ Attendant",
        "↳ Attendant",
      ]);
      // A saga is written out through what undoes its steps and what it runs at its end,
      // where it waits for what a policy gives it, and with a command a policy sends for
      // later landing whenever it does. What holds in the end is asked where nothing is
      // sent for later either, and a sum over what the pockets recorded is a variable each
      // action adds to. Every one of these stands as the built-in search finds it.
      for (const [model, api] of [
        [Remits.Remit, Remits.RemitApi],
        [Remits.Bare, Remits.BareApi],
        [Remits.Stuck, Remits.StuckApi],
        [Remits.Rushed, Remits.RushedApi],
        [Remits.Reopened, Remits.ReopenedApi],
        [Remits.Unlapsed, Remits.UnlapsedApi],
        [Remits.Hasty, Remits.HastyApi],
        [Remits.Deaf, Remits.DeafApi],
        [Remits.Forgetful, Remits.ForgetfulApi],
      ] as const) {
        const remit = (engine: "tla" | "explicit") =>
          Native.check(model, {
            exact: true,
            source: new URL("./fixtures/Remit.model.ts", import.meta.url),
            apis: [api],
            engine,
            checker: CHECKER!,
            proofs: false,
            depth: 3,
            scope: { ids: ["a"], numbers: [1], fields: { id: ["a"], hold: [true, false] } },
          });
        const written = yield* remit("tla");
        expect(written.unread ?? []).toEqual([]);
        expect([model.name, standings(written)]).toEqual([
          model.name,
          standings(yield* remit("explicit")),
        ]);
        expect(Object.values(standings(written))).not.toContain("skipped");
      }
      // A projection a view feeds is counted the same way: a slip for each change.
      for (const [model, api] of [
        [Pantries.Noted, Pantries.NotedApi],
        [Pantries.Unnoted, Pantries.UnnotedApi],
      ] as const) {
        const noted = (engine: "tla" | "explicit") =>
          Native.check(model, {
            exact: true,
            source: new URL("./fixtures/Pantry.model.ts", import.meta.url),
            apis: [api],
            engine,
            checker: CHECKER!,
            proofs: false,
            depth: 3,
            scope: { ids: ["a"], numbers: [1] },
          });
        const written = yield* noted("tla");
        const searched = yield* noted("explicit");
        expect(written.unread ?? []).toEqual([]);
        expect(standings(written)).toEqual(standings(searched));
        expect(steps(written, "ASlipForEveryChange")).toEqual(
          steps(searched, "ASlipForEveryChange"),
        );
      }
      // What reacts is written out too. Each command a policy or a saga waits to send is an
      // action of its own, taken or refused by the state it lands on, so a caller's command
      // lands between any two; and a rule of the model is asked where none waits.
      const reacting = (model: Model.Any, api: Api.Any) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Errands.model.ts", import.meta.url),
          apis: [api],
          engine: "tla",
          checker: CHECKER!,
          proofs: false,
          depth: 3,
          scope: { ids: ["a"], numbers: [1] },
        });
      // A runner that finishes or drops every errand it is asked: kept, by a policy and by
      // the saga a policy starts.
      for (const [model, api] of [
        [Errands, ErrandsApi],
        [Handed, HandedApi],
      ] as const) {
        const kept = yield* reacting(model, api);
        expect(kept.unread ?? []).toEqual([]);
        expect(standings(kept)).toEqual({ NoErrandLeftAsked: "checked" });
      }
      // A policy that says nothing to an errand whose shelf was short leaves it asked.
      const stalled = yield* reacting(Stalled, StalledApi);
      expect(standings(stalled)).toEqual({ NoErrandLeftAsked: "broken" });
      expect(steps(stalled, "NoErrandLeftAsked")).toEqual(["AskErrand", "↳ Shirker"]);
    }),
  120_000,
);

it.effect(
  "a rule that reads a view, or a projection a view feeds, is proved through what the view folds",
  () =>
    Effect.gen(function* () {
      const pantry = (model: Model.Any, api: Api.Any, depth: number) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Pantry.model.ts", import.meta.url),
          apis: [api],
          depth,
          scope: { ids: ["a", "b"], numbers: [1, 2] },
        });
      // A label for each tin says what the tin holds, and one total says what every tin
      // holds. Each command is followed through the view's own `evolve`: the label of the
      // tin in hand and the one total are rows of their own, and every other tin and label
      // is one that stands for any. No search could say this of every pantry.
      const kept = yield* pantry(Pantries.Pantries, Pantries.PantriesApi, 1);
      expect(kept.unread ?? []).toEqual([]);
      expect(standings(kept)).toEqual({
        ALabelSaysWhatItsTinHolds: "proved",
        NoLabelIsBelowNothing: "proved",
        TheStockroomHoldsEveryTin: "proved",
      });
      // A label that is not written as its tin is emptied, and a total that grows as tins
      // are emptied: neither is proved, and three commands break both.
      expect(standings(yield* pantry(Pantries.Smudged, Pantries.SmudgedApi, 1))).toEqual({
        ALabelSaysWhatItsTinHolds: "checked",
        TheStockroomHoldsEveryTin: "checked",
      });
      const smudged = yield* pantry(Pantries.Smudged, Pantries.SmudgedApi, 3);
      expect(standings(smudged)).toEqual({
        ALabelSaysWhatItsTinHolds: "broken",
        TheStockroomHoldsEveryTin: "broken",
      });
      expect(steps(smudged, "ALabelSaysWhatItsTinHolds")).toEqual([
        "ShelveTin",
        "FillTin",
        "EmptyTin",
      ]);
      // A projection that reads a view is given what the view emits. A view that says so
      // each time a label is written feeds a slip for each: proved through the view's
      // `emit`. One that says nothing of an emptying leaves the slips short.
      expect(standings(yield* pantry(Pantries.Noted, Pantries.NotedApi, 1))).toEqual({
        ASlipForEveryChange: "proved",
      });
      expect(standings(yield* pantry(Pantries.Unnoted, Pantries.UnnotedApi, 1))).toEqual({
        ASlipForEveryChange: "checked",
      });
      const unnoted = yield* pantry(Pantries.Unnoted, Pantries.UnnotedApi, 3);
      expect(steps(unnoted, "ASlipForEveryChange")).toEqual(["ShelveTin", "FillTin", "EmptyTin"]);
    }),
  60_000,
);

it.effect(
  "what a saga's whole run adds up, and what it leaves once it has waited, is proved",
  () =>
    Effect.gen(function* () {
      const remit = (
        model: Model.Any,
        api: Api.Any,
        depth: number,
        ids: ReadonlyArray<string> = ["a"],
      ) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Remit.model.ts", import.meta.url),
          apis: [api],
          depth,
          scope: { ids, numbers: [1], fields: { id: ids, hold: [true, false] } },
        });
      // A saga draws from one pocket and pays into another, and pays back what it drew
      // where the pay is refused. No one command keeps what was drawn equal to what was
      // given: everything one run sends does, wherever each command lands, and so does
      // what it has sent where it waits. And no remittance is left moving: its run waits
      // while it is held, goes on when it is released, and settles it or fails it. A held
      // one ends too, by the command a policy schedules.
      const kept = yield* remit(Remits.Remit, Remits.RemitApi, 1);
      expect(kept.unread ?? []).toEqual([]);
      expect(standings(kept)).toEqual({
        NothingIsLost: "proved",
        NoRemittanceLeftMoving: "proved",
        EveryRemittanceEnds: "proved",
      });
      // A caller who can draw by hand, a run that pays nothing back, and a run that draws
      // before it waits: none is proved, though one command finds nothing wrong, and a
      // longer search finds each.
      for (const [model, api] of [
        [Remits.Bare, Remits.BareApi],
        [Remits.Leaky, Remits.LeakyApi],
        [Remits.Stuck, Remits.StuckApi],
      ] as const) {
        expect(standings(yield* remit(model, api, 1))).toEqual({ NothingIsLost: "checked" });
      }
      const bare = yield* remit(Remits.Bare, Remits.BareApi, 3);
      expect(steps(bare, "NothingIsLost")).toEqual(["OpenPocket", "FillPocket", "Draw"]);
      const stuck = yield* remit(Remits.Stuck, Remits.StuckApi, 3);
      expect(standings(stuck)).toEqual({ NothingIsLost: "broken" });
      const leaky = yield* remit(Remits.Leaky, Remits.LeakyApi, 3, ["a", "b"]);
      expect(standings(leaky)).toEqual({ NothingIsLost: "broken" });
      // A run that fails and tells nobody still loses no money, and leaves its remittance
      // moving.
      expect(standings(yield* remit(Remits.Forgetful, Remits.ForgetfulApi, 1))).toEqual({
        NothingIsLost: "proved",
        NoRemittanceLeftMoving: "broken",
      });
      // A remittance set moving again once its run is over, or behind its waiting run's
      // back, and a run given a word it does not know: nothing answers for it.
      for (const [model, api] of [
        [Remits.Reopened, Remits.ReopenedApi],
        [Remits.Rushed, Remits.RushedApi],
        [Remits.Deaf, Remits.DeafApi],
      ] as const) {
        expect(standings(yield* remit(model, api, 1))).toEqual({
          NoRemittanceLeftMoving: "checked",
        });
      }
      const rushed = yield* remit(Remits.Rushed, Remits.RushedApi, 2);
      expect(steps(rushed, "NoRemittanceLeftMoving").at(-1)).toBe("RushRemittance");
      const deaf = yield* remit(Remits.Deaf, Remits.DeafApi, 2);
      expect(steps(deaf, "NoRemittanceLeftMoving")).toContain("ReleaseRemittance");
      // With nothing scheduled to lapse it, a held remittance never ends; and one is left
      // held for as long as what is scheduled has not landed.
      expect(standings(yield* remit(Remits.Unlapsed, Remits.UnlapsedApi, 1))).toEqual({
        EveryRemittanceEnds: "broken",
      });
      expect(standings(yield* remit(Remits.Hasty, Remits.HastyApi, 1))).toEqual({
        NoRemittanceLeftHeld: "broken",
      });
    }),
  120_000,
);

it.effect(
  "a search runs what rewrites and rolls up an instance, and builds its views again",
  () =>
    Effect.gen(function* () {
      const coffers = (model: Model.Any, api: Api.Any) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Strongroom.model.ts", import.meta.url),
          apis: [api],
          depth: 3,
          proofs: false,
          scope: { ids: ["a"], numbers: [1, 2] },
        });
      // A rewrite that changes an owner, one that removes a coffer, and a roll-up that
      // carries the whole state: each is run on every coffer, and every rule is kept.
      const kept = yield* coffers(Strongroom, StrongroomApi);
      expect(kept.unread ?? []).toEqual([]);
      expect(standings(kept)).toEqual({
        "Coffer.NeverOverdrawn": "checked",
        "Coffer.CountsItsDeposits": "checked",
      });
      // Deposits taken away after a withdrawal drew on them leave the coffer overdrawn.
      const burgled = yield* coffers(Burgled, BurgledApi);
      expect(standings(burgled)["Coffer.NeverOverdrawn"]).toBe("broken");
      expect(steps(burgled, "Coffer.NeverOverdrawn")).toEqual([
        "Deposit",
        "Withdraw",
        "⟲ DropDeposits",
      ]);
      // Where a projection is given the events, a rewrite is run all the same: what the
      // projection was given is what the events left would give it.
      const read = yield* Native.check(Tampering, {
        exact: true,
        source: new URL("./fixtures/Vault.model.ts", import.meta.url),
        apis: [TamperingApi],
        depth: 3,
        proofs: false,
        scope: { ids: ["a"], numbers: [1] },
      });
      expect(read.unread ?? []).toEqual([]);
      expect(standings(read)["Coffer.NeverOverdrawn"]).toBe("broken");
      expect(standings(read).AtLeastAsManyEventsAsSlips).toBe("checked");
      // Where views are folded from the events, each is folded again from what every
      // instance recorded once a rewrite has changed it: a coffer whose deposits were
      // doubled, or dropped, and what its owner reads of it still say the same, and so do
      // the reserves, which fold every coffer into one key.
      const mirrored = yield* Native.check(Mirrored, {
        exact: true,
        source: new URL("./fixtures/Safe.model.ts", import.meta.url),
        apis: [MirroredApi],
        depth: 4,
        proofs: false,
        scope: { ids: ["a", "b"], numbers: [1, 2] },
      });
      expect(mirrored.unread ?? []).toEqual([]);
      expect(standings(mirrored).AHoldingSaysTheBalance).toBe("checked");
      expect(standings(mirrored).ReservesAreTheBalances).toBe("checked");
      expect(standings(mirrored)["Coffer.NeverOverdrawn"]).toBe("broken");
    }),
  60_000,
);

it.effect(
  "a rule a command breaks is proved where a policy always has the last word",
  () =>
    Effect.gen(function* () {
      const errands = (model: Model.Any, api: Api.Any, searched: boolean) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Errands.model.ts", import.meta.url),
          apis: [api],
          depth: 2,
          scope: { ids: ["a"], numbers: [1] },
          // With no walks nothing is searched: what stands is what the proof alone says.
          ...(searched ? {} : { engine: "walk" as const, walks: { count: 0 } }),
        }).pipe(Effect.map(standings));
      // Asking an errand leaves it asked, and a runner is waiting for as long as it is. On
      // every way through the runner, whatever it was refused, the last command it sends
      // the errand leaves it done or dropped, whatever a caller did to it meanwhile.
      expect(yield* errands(Errands, ErrandsApi, false)).toEqual({ NoErrandLeftAsked: "proved" });
      expect(yield* errands(Errands, ErrandsApi, true)).toEqual({ NoErrandLeftAsked: "proved" });
      // A policy that says nothing to an errand whose shelf was short has one way through
      // that leaves the errand asked: no proof is had, and a search finds it.
      expect(yield* errands(Stalled, StalledApi, false)).toEqual({ NoErrandLeftAsked: "checked" });
      expect(yield* errands(Stalled, StalledApi, true)).toEqual({ NoErrandLeftAsked: "broken" });
      // A policy that hands the errand to a saga is followed into it: the saga's last word
      // is the policy's. A saga runs once for a key, so it answers for an errand only
      // because one asked once is never asked again.
      expect(yield* errands(Handed, HandedApi, false)).toEqual({ NoErrandLeftAsked: "proved" });
      expect(yield* errands(Handed, HandedApi, true)).toEqual({ NoErrandLeftAsked: "proved" });
      // A ticket that can be asked again once dropped is asked with no run left to end it.
      const redo = yield* Native.check(Redo, {
        exact: true,
        source: new URL("./fixtures/Redo.model.ts", import.meta.url),
        apis: [RedoApi],
        depth: 2,
        scope: { ids: ["a"], numbers: [1] },
      });
      expect(standings(redo).NoTicketLeftAsked).toBe("broken");
    }),
  60_000,
);

it.effect(
  "a saga only an operator starts is started, and runs the rewrites it runs",
  () =>
    Effect.gen(function* () {
      const emptied = (rewrites: boolean) =>
        Native.check(Emptied, {
          exact: true,
          source: new URL("./fixtures/Emptied.model.ts", import.meta.url),
          apis: [EmptiedApi],
          depth: 3,
          proofs: false,
          rewrites,
          scope: { ids: ["a"], numbers: [1, 2] },
        });
      // The saga reads the coffer, loops over what it found, withdraws and rewrites. Only
      // it withdraws, so a coffer withdrawn from is one it ran on; and what the coffer's
      // owner reads is built again once the saga has doubled the deposits.
      const run = yield* emptied(true);
      expect(run.unread ?? []).toEqual([]);
      expect(standings(run).SomethingWasWithdrawn).toBe("reached");
      expect(steps(run, "SomethingWasWithdrawn")).toContain("▶ Empty on a");
      expect(standings(run).WhatIsKeptIsTheBalance).toBe("checked");
      // With what an operator runs left out, nothing starts it, and the report says so.
      const left = yield* emptied(false);
      expect(standings(left).SomethingWasWithdrawn).toBe("unreached");
      // That is what the options asked for, and not code that could not be run.
      expect(left.unread ?? []).toEqual([]);
      expect(left.left).toEqual([
        "Empty is not started: nothing in the model starts it, and what an operator runs is left out",
      ]);
    }),
  60_000,
);

it.effect(
  "a sum two aggregates share is proved across a command and the saga that finishes it",
  () =>
    Effect.gen(function* () {
      const tally = (api: Api.Any, depth: number, proofs: boolean) =>
        Native.check(Slips, {
          exact: true,
          source: new URL("./fixtures/Slips.model.ts", import.meta.url),
          apis: [api],
          depth,
          proofs,
          scope: { ids: ["a"], numbers: [1] },
        }).pipe(Effect.map(standings));
      // No one command keeps it: the draw adds to one side and the payment to the other. A
      // slip asked, its draw and its payment are one step, since nothing a caller can send
      // changes a slip between them.
      expect(yield* tally(SlipsApi, 1, true)).toEqual({ PaidIsWhatWasDrawn: "proved" });
      // Where a caller can raise what a slip asks between the draw and the payment, the slip
      // is paid more than was drawn: no proof is had, and a search finds it.
      expect(yield* tally(RaisingApi, 1, true)).toEqual({ PaidIsWhatWasDrawn: "checked" });
      expect(yield* tally(RaisingApi, 3, false)).toEqual({ PaidIsWhatWasDrawn: "broken" });
    }),
  60_000,
);

it.effect(
  "a sum is proved through a rewrite that changes nothing the sum reads",
  () =>
    Effect.gen(function* () {
      const vault = (model: Model.Any, api: Api.Any) =>
        Native.check(model, {
          exact: true,
          source: new URL("./fixtures/Vault.model.ts", import.meta.url),
          apis: [api],
          depth: 1,
          scope: { ids: ["a"], numbers: [1] },
        }).pipe(Effect.map(standings));
      // The rewrite changes who a coffer belongs to. What a coffer holds is folded again
      // from what the rewrite left, and is shown to differ in nothing but the owner; and
      // the sum reads each rewritten event as it read the event it was.
      expect((yield* vault(Forgetting, ForgettingApi)).HoldsWhatWasPaidIn).toBe("proved");
      // A projection is given a row for each deposit, and the rewrite touches no deposit.
      expect((yield* vault(Forgetting, ForgettingApi)).ASlipForEveryDeposit).toBe("proved");
      // Deposits taken away, or doubled, are not read the same: nothing is proved of it.
      const tampering = yield* vault(Tampering, TamperingApi);
      expect(tampering.ASlipForEveryDeposit).toBe("checked");
      expect(tampering.AtLeastAsManyEventsAsSlips).toBe("checked");
      expect(tampering.DepositsWereAllPositive).toBe("checked");
    }),
  60_000,
);

it.effect("with no scope, a search is run with values the engine makes", () =>
  Effect.gen(function* () {
    const source = new URL("./fixtures/Depot.model.ts", import.meta.url);
    const report = yield* Native.check(Depots, { exact: true, source, apis: [DepotsApi] });
    const standing = (found: Native.Report) =>
      Object.fromEntries(found.rules.map((rule) => [rule.name, rule.standing]));
    // Nothing says how far to go: it goes on until nothing is left to find.
    expect(report.depth).toBe("any");
    expect(report.complete).toBe(true);
    expect(standing(report)).toEqual({
      ACrateIsLoaded: "reached",
      AColdDepotOpens: "reached",
      "Crate.HoldsNoMoreThanItsLimit": "broken",
    });
    const trace = (name: string) => report.rules.find((rule) => rule.name === name)?.trace ?? [];
    // A crate's id is one only the policy makes, of the depot's: the search finds it by
    // running what reacts, and gives it to the field that names a crate. A weight is tried
    // at the least its schema allows and each side of what the handler holds it against.
    expect(trace("Crate.HoldsNoMoreThanItsLimit").map((step) => step.trim())).toEqual([
      'OpenDepot {"_tag":"OpenDepot","depotId":"depot-1","grade":"plain","sign":"S-1"}',
      "↳ Stocking",
      'LoadCrate {"_tag":"LoadCrate","crateId":"depot-1-crate","weight":1}',
      'LoadCrate {"_tag":"LoadCrate","crateId":"depot-1-crate","weight":750}',
    ]);
    // A field held to something no value is made for is tried with the examples its
    // schema gives. One with none, and a check none is found for, is given no value its
    // schema would refuse: the command is not sent, and the report says so.
    expect(report.unread ?? []).toEqual([
      "SealDepot.seal is held to something no value is made for, and nothing with it is sent: give its schema `examples`, and they are what is tried",
    ]);
    expect(report.rules.flatMap((rule) => rule.trace ?? []).join(" ")).not.toContain("SealDepot");
    // A field its schema names every value of is tried with each.
    expect(trace("AColdDepotOpens")[0]).toContain('"grade":"cold"');
    // A field named values keeps them, and the rest are still made: two loads of 400 go
    // past the limit, on the crate the policy made.
    const pinned = yield* Native.check(Depots, {
      exact: true,
      source,
      apis: [DepotsApi],
      values: { weight: [400] },
    });
    expect(
      (pinned.rules.find((rule) => rule.name === "Crate.HoldsNoMoreThanItsLimit")?.trace ?? []).map(
        (step) => step.trim(),
      ),
    ).toEqual([
      'OpenDepot {"_tag":"OpenDepot","depotId":"depot-1","grade":"plain","sign":"S-1"}',
      "↳ Stocking",
      'LoadCrate {"_tag":"LoadCrate","crateId":"depot-1-crate","weight":400}',
      'LoadCrate {"_tag":"LoadCrate","crateId":"depot-1-crate","weight":400}',
    ]);
    // The values a scope names by default reach none of it: none is a sign its schema
    // allows, so no depot is opened at all.
    const scoped = yield* Native.check(Depots, {
      exact: true,
      source,
      apis: [DepotsApi],
      scope: {},
      depth: 3,
    });
    expect(standing(scoped)).toEqual({
      ACrateIsLoaded: "unreached",
      AColdDepotOpens: "unreached",
      "Crate.HoldsNoMoreThanItsLimit": "checked",
    });
  }),
);

it.effect(
  "with no z3 installed, the solver that comes with the package proves the same",
  () =>
    Effect.gen(function* () {
      const options = {
        source: new URL("./fixtures/Rush.model.ts", import.meta.url),
        apis: [RushApi],
        scope,
        depth: 1,
      };
      const standing = (report: Native.Report) =>
        Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      const installed = yield* Native.check(Rush, options);
      expect(Object.values(standing(installed))).toContain("proved");
      // The engine is always told of the solver built for WebAssembly, and Node to run it
      // with: it asks that one where it carries no solver and finds no `z3` on the path.
      const sent = Native.request(Rush, options) as {
        readonly solver?: string;
        readonly fallback?: ReadonlyArray<string>;
      };
      expect(sent.solver).toBeUndefined();
      expect(sent.fallback?.[0]).toBe(process.execPath);
      expect(sent.fallback?.[1]).toMatch(/symbolic\/bin\/z3\.mjs$/);
      // A path with nothing on it: a rule proved with one solver is proved with the other.
      const path = process.env.PATH;
      const without = yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          process.env.PATH = "/nowhere";
        }),
        () => Native.check(Rush, options),
        () =>
          Effect.sync(() => {
            process.env.PATH = path;
          }),
      );
      expect(standing(without)).toEqual(standing(installed));
    }),
  120_000,
);

it.effect("the engine's program is the one named, and a missing one says so", () =>
  Effect.gen(function* () {
    // Named in the environment, as whatever provides configuration gives it.
    const failed = yield* Native.check(Depots, {
      exact: true,
      source: new URL("./fixtures/Depot.model.ts", import.meta.url),
      apis: [DepotsApi],
    }).pipe(
      Effect.flip,
      Effect.provide(
        ConfigProvider.layer(ConfigProvider.fromUnknown({ SYMBOLIC_BINARY: "/nowhere/symbolic" })),
      ),
    );
    expect(failed.reason).toContain("/nowhere/symbolic is not there: it is the engine's program");
    expect(Native.binary("/nowhere/symbolic")).toBe("/nowhere/symbolic");
    // Left unnamed, it is the one built here, or the one the package ships.
    expect(Native.binary()).not.toBe("/nowhere/symbolic");
  }),
);

it.effect(
  "the values it makes are what the reactions turn on too: what a system answers, and what a policy holds a number against",
  () =>
    Effect.gen(function* () {
      const broken = (report: Native.Report) =>
        report.rules.filter((rule) => rule.standing === "broken").map((rule) => rule.name);
      // A ticket's id is the number an external system hands out: it answers with more
      // than one, and the event delivered again is given another.
      const tickets = yield* Native.check(Tickets, {
        exact: true,
        source: new URL("./fixtures/Ticket.model.ts", import.meta.url),
        apis: [TicketsApi],
        externals: [Numbers],
      });
      expect(broken(tickets)).toEqual(["OneTicketPerSeat"]);
      // A saga's step run again asks again, and is answered with another.
      const booking = yield* Native.check(Booking, {
        exact: true,
        source: new URL("./fixtures/Booking.model.ts", import.meta.url),
        apis: [BookingApi],
        externals: [Numbers],
      });
      expect(broken(booking)).toEqual(["OneTicketPerSeat"]);
      // An order is held where the risk service's score is past what the policy holds it
      // against, and is big where its total reaches what its handler does: neither number
      // is in a schema, and both are found by running the code on a number that stands
      // for the field.
      const shop = yield* Native.check(Shop, {
        exact: true,
        source: new URL("./fixtures/Shop.model.ts", import.meta.url),
        apis: [ShopApi],
        externals: [Risk],
      });
      expect(broken(shop)).toEqual(["NoOrderIsBig", "NoOrderIsHeld"]);
    }),
  60_000,
);

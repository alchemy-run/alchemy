import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Baskets, BasketsApi } from "./fixtures/Basket.model.ts";
import { Jars, JarsApi, Safes, SafesApi } from "./fixtures/Cents.model.ts";
import { Tallies, TalliesApi } from "./fixtures/Counted.model.ts";
import { Cubbies, CubbiesApi, Grabby, GrabbyApi } from "./fixtures/Cubby.model.ts";
import { Faces, FacesApi } from "./fixtures/Face.model.ts";
import { Mall, MallApi } from "./fixtures/Mall.model.ts";
import { Post, PostApi } from "./fixtures/Parcel.model.ts";
import { Shop, ShopApi } from "./fixtures/Shop.model.ts";
import { Stalls, StallsApi } from "./fixtures/Stalls.model.ts";
import { Meters, MetersApi, Tabs, TabsApi } from "./fixtures/Tab.model.ts";
import { Volumes, VolumesApi } from "./fixtures/Volume.model.ts";

// What a proof follows, each with a rule beside it that is not so: one proved where the
// other is broken is a proof that reads the code, and not one that says yes to anything.
// `NativeCorpus.test.ts` runs the same models for real, and no run breaks what is proved.

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

const said = (report: Pick<Native.Report, "rules">) =>
  Object.fromEntries(
    report.rules.map((rule) => [
      rule.name,
      rule.unproved === undefined
        ? rule.standing
        : `${rule.standing}: ${rule.unproved.split("\n")[0]}`,
    ]),
  );

it.effect(
  "a rule of a list a state holds is proved through what is put in it and taken out",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Baskets, {
        source: fixture("Basket.model.ts"),
        apis: [BasketsApi],
        proofs: true,
        // The basket's schema says its items are any whole numbers, so what a half of
        // them comes to is not shown to be one JavaScript holds exactly.
        exact: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(said(report)).toEqual({
        "Basket.CountIsNotBelowNothing": "proved",
        "Basket.EveryItemIsAbove": "proved",
        "Basket.CountIsHowMany": "proved",
        "Basket.TotalIsTheSum": "proved",
        "Basket.NoItemIsThree": "broken",
        "Basket.HoldsAtMostOne": "broken",
        // One rule a proof does not follow no longer stops the rest.
        "Basket.TheFirstIsAbove":
          "checked: the proof is not followed through the rule: line 43, a value read by its place, `list[i]` is something only a search runs",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  // A basket holds a list with no most to it: a search of one never runs out, and stops at its limit.
  300_000,
);

it.effect(
  "what is left of a division, a place in a list written out, and a text written into are proved",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Faces, {
        source: fixture("Face.model.ts"),
        apis: [FacesApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(said(report)).toEqual({
        "Face.StaysOnTheFace": "proved",
        "Face.LeftIsWithinFive": "proved",
        "Face.LeftIsNotBelowNothing": "broken",
        "Face.LabelSaysDial": "proved",
        // How long a text is counts halves of sixteen bits, which the solver does not.
        "Face.LabelIsShort":
          "checked: the proof is not followed through the rule: line 36, `.length` is something only a search runs",
        "Face.LabelIsOnlyTheWord": "broken",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "what a rule says of every other instance is not taken where there is none",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Stalls, {
        source: fixture("Stalls.model.ts"),
        apis: [StallsApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
        // Each held of no horse and no barn, and the first horse stabled does not break it:
        // the second does. Taken as held of another horse that is not there, each was proved.
        EveryHorseIsInEveryBarn: "broken",
        EveryBarnHoldsEveryHorse: "broken",
        NoBarnIsCountedBelowNothing: "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a rule kept only by something nobody wrote down is proved by trying what could keep it",
  () =>
    Effect.gen(function* () {
      const hold = yield* Effect.promise(() => import("./fixtures/Hold.model.ts"));
      const report = yield* Native.check(hold.Wallets, {
        source: fixture("Hold.model.ts"),
        apis: [hold.WalletsApi],
        proofs: true,
        depth: 2,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      // The wallet is never overdrawn because no more is held of it than it has. Nobody
      // declared that. It is tried, every command keeps it, and with it the rule is proved.
      expect(rules["Wallet.NeverOverdrawn"]!.standing).toBe("proved");
      // The till is written the same way with one guard wrong: more can be held than is
      // there. What was tried is not kept, so it is not taken, and the rule is broken.
      expect(rules["Till.NeverOverdrawn"]!.standing).toBe("broken");
      // Only the rules that were declared are reported: what was tried is no rule of the model.
      expect(report.rules.map((rule) => rule.name)).toEqual([
        "Wallet.NeverOverdrawn",
        "Till.NeverOverdrawn",
      ]);
      // The real code overdraws the till by the commands the search gives.
      const real = (hold.Till as unknown as { readonly definition: Tills }).definition;
      let till = { balance: 0, held: 0 };
      for (const step of rules["Till.NeverOverdrawn"]!.trace!) {
        const sent = /^(\w+) (\{.*\})/.exec(step);
        if (!sent) continue;
        const input = JSON.parse(sent[2]!) as { amount: number };
        const events = real.decide[sent[1]!]!(till, input);
        if (Array.isArray(events))
          for (const event of events) till = real.evolve[event._tag]!(till, event);
      }
      expect(real.invariants.NeverOverdrawn!(till)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a loop every turn of which is known, and a name given another value, are followed by a proof",
  () =>
    Effect.gen(function* () {
      const loops = yield* Effect.promise(() => import("./fixtures/Loops.model.ts"));
      const report = yield* Native.check(loops.Loops, {
        source: fixture("Loops.model.ts"),
        apis: [loops.LoopsApi],
        proofs: true,
        depth: 2,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(said(report)).toEqual({
        // The meter's handler adds its fees up in a loop over a list, skips one with
        // `continue`, and adds more in a counted loop or in the other branch of an `if`.
        // Each turn is known, so a proof follows them: what the fees come to is a number.
        "Meter.FeesAreNeverBelowNothing": "proved",
        "Meter.FeesAreNoMoreThanWhatWasPaid": "proved",
        // And that number is seven for a rush of one, which is more than six.
        "Meter.FeesAreNoMoreThanSixACharge": "broken",
        // The tally's loop ends on what a command says: no proof follows it, and it says so.
        "Tally.NeverBelowNothing":
          "checked: the proof is not followed through Count: a loop that ends on a value that is not known is something only a search runs",
      });
      // The real code charges what the search says it does.
      const real = (
        loops.Meter as unknown as {
          readonly definition: {
            readonly decide: Record<string, (state: unknown, input: unknown) => unknown>;
          };
        }
      ).definition;
      const fee = (rush: boolean) =>
        (
          real.decide.Charge!({ paid: 0, fees: 0 }, { id: "a", amount: 1, rush }) as ReadonlyArray<{
            readonly fee: number;
          }>
        )[0]!.fee;
      expect([fee(false), fee(true)]).toEqual([6, 7]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "what an aggregate says of each change reads the events the command recorded",
  () =>
    Effect.gen(function* () {
      const office = yield* Effect.promise(() => import("./fixtures/Stamp.model.ts"));
      const report = yield* Native.check(office.Office, {
        source: fixture("Stamp.model.ts"),
        apis: [office.OfficeApi],
        proofs: true,
        depth: 2,
      });
      // A transition is given the events beside the states and the command: a rule that
      // reads them is run, and not named as code the engine does not give.
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(said(report)).toEqual({
        "Form.AStampIsRecordedForEachOne": "proved",
        "Form.EachCommandRecordsOne": "proved",
        // Who stamped is in the event, and nowhere in the state: a clerk does too.
        "Form.OnlyAManagerStamps": "broken",
      });
      const broken = report.rules.find((rule) => rule.name === "Form.OnlyAManagerStamps")!;
      expect(broken.trace).toEqual(['Stamp {"_tag":"Stamp","by":"clerk","id":"form-1"}']);
      // The real rule, of what the real `decide` records for that command.
      const real = (
        office.Form as unknown as {
          readonly definition: {
            readonly decide: Record<
              string,
              (state: unknown, input: unknown) => ReadonlyArray<unknown>
            >;
            readonly transitions: Record<string, (step: unknown) => boolean>;
          };
        }
      ).definition;
      const before = { stamps: 0, filed: false };
      const events = real.decide.Stamp!(before, { id: "form-1", by: "clerk" });
      const step = { before, after: { stamps: 1, filed: false }, command: {}, events };
      expect(real.transitions.OnlyAManagerStamps!(step)).toBe(false);
      expect(real.transitions.AStampIsRecordedForEachOne!(step)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

interface Tills {
  readonly decide: Record<
    string,
    (state: { balance: number; held: number }, input: { amount: number }) => unknown
  >;
  readonly evolve: Record<
    string,
    (
      state: { balance: number; held: number },
      event: { _tag: string },
    ) => { balance: number; held: number }
  >;
  readonly invariants: Record<string, (state: { balance: number; held: number }) => boolean>;
}

it.effect(
  "what a reaction only says is nothing done, and an effect a proof does not follow is not",
  () =>
    Effect.gen(function* () {
      const errands = yield* Effect.promise(() => import("./fixtures/Errands.model.ts"));
      const rule = (
        model: Parameters<typeof Native.check>[0],
        api: NonNullable<Parameters<typeof Native.check>[1]["apis"]>[number],
        depth: number,
      ) =>
        Native.check(model, {
          source: fixture("Errands.model.ts"),
          apis: [api],
          proofs: true,
          depth,
        }).pipe(
          Effect.map((report) => {
            expect(report.unread ?? []).toEqual([]);
            expect(report.refuted ?? []).toEqual([]);
            return said(report).NoErrandLeftAsked;
          }),
        );
      // A reaction that logs and names a span as it goes ends each errand as it did.
      expect(yield* rule(errands.Cried, errands.CriedApi, 2)).toBe("proved");
      // One that drops an errand only where an effect written inside it gives nothing
      // never drops one: a search finds the errand left asked.
      expect(yield* rule(errands.Idle, errands.IdleApi, 2)).toBe("broken");
      // And with no search to say so, the proof does not pass the rule: it does not
      // follow that effect, and does not take it for nothing done and go on to the drop.
      expect(yield* rule(errands.Idle, errands.IdleApi, 0)).toBe(
        "checked: AskErrand is not shown to keep it",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a state made by its schema from fields the command checked is proved, not stopped where `make` refuses",
  () =>
    Effect.gen(function* () {
      // #4019: `Last.make` refuses a name too long, but the command already checked it, so
      // no input reaches that side, and it does not keep the rule from being proved.
      const report = yield* Verify.model(Tallies, {
        source: fixture("Counted.model.ts"),
        apis: [TalliesApi],
        depth: 1,
      });
      expect(report.unread).toEqual([]);
      expect(said(report)).toEqual({ "Tally.ATallyIsNeverNegative": "proved" });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a rule is proved through the library where a contract says what its functions do",
  () =>
    Effect.gen(function* () {
      // `Number.clamp`, `Option.map`, `Option.filter`, `Option.getOrElse` and the `Result`
      // functions are read from their contracts (`crates/symbolic/contracts`), which a test holds to effect itself.
      const report = yield* Native.check(Volumes, {
        source: fixture("Volume.model.ts"),
        apis: [VolumesApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      const standing = said(report);
      expect({
        ...standing,
        "Volume.BetweenBounds": standing["Volume.BetweenBounds"]?.split(":")[0],
      }).toEqual({
        "Volume.InRange": "proved",
        "Volume.TurnedOrAtStart": "proved",
        "Volume.BigTurnsKeepItInRange": "proved",
        "Volume.AtMostFive": "broken",
        "Volume.NeverTurned": "broken",
        "Volume.ReadBackInRange": "proved",
        "Volume.ReadBackFails": "broken",
        "Volume.TaggedTurn": "proved",
        "Volume.TaggedTurnOnce": "broken",
        // A function of the library with no contract is run only on what is known whole: the
        // rule is held by the search alone.
        "Volume.BetweenBounds": "checked",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule over a bigint is proved for every whole number, past what a number holds",
  () =>
    Effect.gen(function* () {
      const safes = yield* Native.check(Safes, {
        source: fixture("Cents.model.ts"),
        apis: [SafesApi],
        proofs: true,
      });
      expect(safes.unread ?? []).toEqual([]);
      expect(said(safes)).toEqual({ "Safe.NeverNegative": "proved" });
      // A fee taken from an empty jar leaves it below nothing: a proof cannot keep the
      // rule, and a search breaks it.
      const jars = yield* Native.check(Jars, {
        source: fixture("Cents.model.ts"),
        apis: [JarsApi],
        proofs: true,
      });
      expect(said(jars)).toEqual({
        "Jar.NeverNegative": "broken",
        "Jar.WholeAfterHalving": "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule over decimals is proved of the exact numbers they are",
  () =>
    Effect.gen(function* () {
      const tabs = yield* Native.check(Tabs, {
        source: fixture("Tab.model.ts"),
        apis: [TabsApi],
        proofs: true,
        // A tab doubled without end has no last state: the search goes this far.
        limit: 20_000,
      });
      expect(tabs.unread ?? []).toEqual([]);
      expect(said(tabs)).toEqual({
        "Tab.NeverNegative": "proved",
        "Tab.AtMostOneAndAHalf": "broken",
      });
      const meters = yield* Native.check(Meters, {
        source: fixture("Tab.model.ts"),
        apis: [MetersApi],
        proofs: true,
        limit: 20_000,
      });
      expect(said(meters)).toEqual({
        "Meter.InRange": "proved",
        "Meter.BelowTen": "broken",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule written with effect/Match is proved through the matcher's contract",
  () =>
    Effect.gen(function* () {
      const cubbies = yield* Native.check(Cubbies, {
        source: fixture("Cubby.model.ts"),
        apis: [CubbiesApi],
        proofs: true,
        limit: 20_000,
      });
      expect(cubbies.unread ?? []).toEqual([]);
      expect(said(cubbies)).toEqual({
        "Cubby.NeverNegative": "proved",
        "Cubby.AtMostFiveHundred": "broken",
        "Cubby.SealedKeepsItsHold": "proved",
      });
      // A grab never asks whether the cubby holds enough.
      const grabby = yield* Native.check(Grabby, {
        source: fixture("Cubby.model.ts"),
        apis: [GrabbyApi],
        proofs: true,
        limit: 20_000,
      });
      expect(said(grabby)).toEqual({ "GrabbyCubby.NeverNegative": "broken" });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule that joins two lists by id is proved of the one item under each id",
  () =>
    Effect.gen(function* () {
      const standing = (report: Pick<Native.Report, "rules">, name: string) =>
        said(report)[name]?.split(":")[0];
      // Between two aggregates: a printed label has a shipped parcel under its id.
      const post = yield* Native.check(Post, {
        source: fixture("Parcel.model.ts"),
        apis: [PostApi],
        proofs: true,
      });
      expect(standing(post, "APrintedLabelHasAShippedParcel")).toBe("proved");
      expect(standing(post, "APrintedLabelHasAParcelThatIsNotLost")).toBe("broken");
      // Between an aggregate and a view, and an aggregate and what a projection was given.
      const mall = yield* Native.check(Mall, {
        source: fixture("Mall.model.ts"),
        apis: [MallApi],
        proofs: true,
      });
      expect(standing(mall, "AShopWithASaleHasTakings")).toBe("proved");
      expect(standing(mall, "EverySaleHasAReceipt")).toBe("proved");
      // Between a view and an aggregate.
      const shop = yield* Native.check(Shop, {
        source: fixture("Shop.model.ts"),
        apis: [ShopApi],
        proofs: true,
      });
      expect(standing(shop, "SpendIsTheTotal")).toBe("proved");
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

import * as Explore from "@alchemy.run/domain/Explore";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import { Chores, ChoresApi, Lingering, LingeringApi } from "./fixtures/Chore.model.ts";
import { Race, RaceApi } from "./fixtures/Judge.model.ts";
import { Mall, MallApi } from "./fixtures/Mall.model.ts";
import { Post, PostApi } from "./fixtures/Parcel.model.ts";
import { Relay, RelayApi, Solo, SoloApi, Spiteful, SpitefulApi } from "./fixtures/Relay.model.ts";
import { Ropes, RopesApi } from "./fixtures/Rope.model.ts";
import { Hasty, HastyApi, Shop, ShopApi } from "./fixtures/Shop.model.ts";
import { Leaky, LeakyApi, Tills, TillsApi } from "./fixtures/Till.model.ts";
import {
  Forgetting,
  ForgettingApi,
  Tampering,
  TamperingApi,
  Vault,
  VaultApi,
} from "./fixtures/Vault.model.ts";
import { Election, ElectionApi } from "./fixtures/Vote.model.ts";
import { Wires, WiresApi } from "./fixtures/Wire.model.ts";

// A model's invariant about many instances at once is proved for every
// sequence where each step keeps it: a new instance, each command and each
// decision, from any model the rules allow. The instances a step does not
// touch are not looked into, and what they add up to is the same before the
// step and after it.

const rules = (model: Model.Any, api: Api.Any, file: string) =>
  Verify.replayed(model, {
    source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
    apis: [api],
    depth: 2,
    walks: { count: 0 },
  }).pipe(
    Effect.map((report) => Object.fromEntries(report.rules.map((rule) => [rule.name, rule]))),
    Effect.provide(NodeServices.layer),
  );

it.effect(
  "a count over every instance and the events they recorded is proved",
  () =>
    Effect.gen(function* () {
      const election = yield* rules(Election, ElectionApi, "Vote");
      expect(election["Election.CastBallotsAreCounted"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a sum two instances change in one decision is proved",
  () =>
    Effect.gen(function* () {
      const tills = yield* rules(Tills, TillsApi, "Till");
      expect(tills["Tills.HoldsWhatWasStocked"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a sum a decision loses a cent of is broken, not proved",
  () =>
    Effect.gen(function* () {
      const leaky = yield* rules(Leaky, LeakyApi, "Till");
      expect(leaky["Leaky.HoldsWhatWasStocked"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule another rule makes true of every step is proved with it",
  () =>
    Effect.gen(function* () {
      const election = yield* rules(Election, ElectionApi, "Vote");
      // Withdrawing a ballot that weighs less than nothing would add weight: by itself the
      // rule is not kept from any ballot the schema allows. Another rule says no ballot
      // weighs less than nothing, every command keeps that one, and with it this one holds.
      expect(election["Election.NoBallotWeighsLessThanNothing"]).toMatchObject({
        standing: "proved",
      });
      expect(election["Election.WeightIsWhatWasCast"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a rule true only of as many instances as a search makes is checked",
  () =>
    Effect.gen(function* () {
      const election = yield* rules(Election, ElectionApi, "Vote");
      // A search addresses two ballots. A third is one more step.
      expect(election["Election.AtMostTwoBallots"]).toMatchObject({
        standing: "checked",
        unproved: { by: "a new Ballot" },
      });
    }),
  120_000,
);

it.effect(
  "a rule that reads an item by its place is checked: the proof does not know what the rest holds",
  () =>
    Effect.gen(function* () {
      const election = yield* rules(Election, ElectionApi, "Vote");
      expect(election["Election.TheFirstBallotIsLight"]).toMatchObject({ standing: "checked" });
      // Copying the list, looping over it, and handing it to `Array` all read its items one by one.
      for (const name of ["ACopyHoldsAtMostTwo", "ALoopCountsAtMostTwo", "ArrayFromHoldsAtMostTwo"])
        expect(election[`Election.${name}`], name).toMatchObject({ standing: "checked" });
      // The first event a rope recorded: four commands break the rule, and no proof says otherwise.
      const ropes = yield* rules(Ropes, RopesApi, "Rope");
      expect(ropes["Ropes.AnEarlySlackIsNeverPulledTaut"]).toMatchObject({ standing: "checked" });
    }),
  120_000,
);

it.effect(
  "a rule that is not proved says what the proof could not follow",
  () =>
    Effect.gen(function* () {
      const election = yield* rules(Election, ElectionApi, "Vote");
      expect(election["Election.TheFirstBallotIsLight"]?.unproved).toMatchObject({
        verdict: { _tag: "Unknown", reason: "the rule reads 0 of a list of the model" },
      });
    }),
  120_000,
);

it.effect(
  "a projection's rows are counted against the events its instances recorded",
  () =>
    Effect.gen(function* () {
      const vault = yield* rules(Vault, VaultApi, "Vault");
      expect(vault["Vault.ASlipForEveryDeposit"]).toMatchObject({ standing: "proved" });
      expect(vault["Vault.HoldsWhatWasPaidIn"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a rewrite that leaves alone what a rule reads of the events does not stand in its way",
  () =>
    Effect.gen(function* () {
      // It changes who a coffer belongs to. The rule counts deposits.
      const forgetting = yield* rules(Forgetting, ForgettingApi, "Vault");
      expect(forgetting["Forgetting.ASlipForEveryDeposit"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a rule that reads a state is not proved where a rewrite folds the state again",
  () =>
    Effect.gen(function* () {
      const forgetting = yield* rules(Forgetting, ForgettingApi, "Vault");
      expect(forgetting["Forgetting.HoldsWhatWasPaidIn"]).toMatchObject({
        standing: "checked",
        unproved: { by: "the rewrite ForgetOwner" },
      });
    }),
  120_000,
);

it.effect(
  "a rewrite that removes or changes the events a rule reads leaves the rule checked",
  () =>
    Effect.gen(function* () {
      const tampering = yield* rules(Tampering, TamperingApi, "Vault");
      // Dropping the deposits leaves the slips for them.
      expect(tampering["Tampering.ASlipForEveryDeposit"]).toMatchObject({
        standing: "checked",
        unproved: { by: "the rewrite DropDeposits" },
      });
      // Counting the events a coffer holds: fewer, once the deposits are gone.
      expect(tampering["Tampering.AtLeastAsManyEventsAsSlips"]).toMatchObject({
        standing: "checked",
        unproved: { by: "the rewrite DropDeposits" },
      });
      expect(tampering["Tampering.DepositsWereAllPositive"]).toMatchObject({
        standing: "checked",
      });
    }),
  120_000,
);

it.effect(
  "a rule that counts what is in flight between two steps is proved, where one that does not is broken",
  () =>
    Effect.gen(function* () {
      const wires = yield* rules(Wires, WiresApi, "Wire");
      // The purses, and the wires that carry money: one list after the other, added up.
      expect(wires["Wires.NoMoneyIsLostInFlight"]).toMatchObject({ standing: "proved" });
      // A wire that was sent and has not landed holds money no purse does.
      expect(wires["Wires.ThePursesHoldWhatWasPutIn"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule that finds one instance among all the others is proved",
  () =>
    Effect.gen(function* () {
      const post = yield* rules(Post, PostApi, "Parcel");
      // Of every label: some parcel has its id and was shipped. The step touches one label and
      // one parcel; of any other label, the parcel it had before is the parcel it has after.
      expect(post["Post.APrintedLabelHasAShippedParcel"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "the same rule of something a later command undoes is broken, not proved",
  () =>
    Effect.gen(function* () {
      const post = yield* rules(Post, PostApi, "Parcel");
      // A parcel is lost after its label is printed.
      expect(post["Post.APrintedLabelHasAParcelThatIsNotLost"]).toMatchObject({
        standing: "broken",
      });
      expect(post["Post.EveryParcelButTwoIsShipped"]).toMatchObject({
        standing: "checked",
        unproved: { by: "a new Parcel" },
      });
    }),
  120_000,
);

it.effect(
  "a rule about a view is proved: each key is folded from the events a step records",
  () =>
    Effect.gen(function* () {
      const mall = yield* rules(Mall, MallApi, "Mall");
      // A view of a view: the best a shop has done is at least what it has now.
      expect(mall["Mall.BestIsAtLeastNow"]).toMatchObject({ standing: "proved" });
      // A projection's rows, found by the sale they are of.
      expect(mall["Mall.EverySaleHasAReceipt"]).toMatchObject({ standing: "proved" });
      // Each shop's takings are the sum of its sales. A shop with no takings yet has no sale
      // that stands, by the rule below: a sum that came to something would have a sale behind it.
      expect(mall["Mall.TakingsAreTheSales"]).toMatchObject({ standing: "proved" });
      // The rule a longer one leans on: each sale that stands was counted somewhere.
      expect(mall["Mall.AShopWithASaleHasTakings"]).toMatchObject({ standing: "proved" });
      // Takings go down on a refund: the rule that says they never do is broken.
      expect(mall["Mall.TakingsNeverFall"]).toMatchObject({ standing: "broken" });
      const shop = yield* rules(Shop, ShopApi, "Shop");
      // What the view holds of an order is the order's total.
      expect(shop["Shop.SpendIsTheTotal"]).toMatchObject({ standing: "proved" });
      // No caller holds an order: only the policy does, and only one the view said was big.
      // A step is a caller's command with what reacts to it.
      expect(shop["Shop.OnlyBigOrdersAreHeld"]).toMatchObject({ standing: "proved" });
      // No order is big, and none is held: a sequence places a big one, and holds it.
      expect(shop["Shop.NoOrderIsBig"]).toMatchObject({ standing: "broken" });
      expect(shop["Shop.NoOrderIsHeld"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule a policy breaks is broken, where the same rule of a policy that keeps it is proved",
  () =>
    Effect.gen(function* () {
      // This policy holds every order it sees placed, small ones too.
      const hasty = yield* rules(Hasty, HastyApi, "Shop");
      expect(hasty["Hasty.OnlyBigOrdersAreHeld"]).toMatchObject({ standing: "broken" });
      // And no proof said otherwise: a rule proved and broken at once is reported as a disagreement.
      const report = yield* Verify.replayed(Hasty, {
        source: new URL("./fixtures/Shop.model.ts", import.meta.url),
        apis: [HastyApi],
        depth: 2,
        walks: { count: 0 },
      }).pipe(Effect.provide(NodeServices.layer));
      expect(report.explored.disagreements).toEqual([]);
    }),
  120_000,
);

it.effect(
  "a search that looks again at every proved rule finds none of them broken",
  () =>
    Effect.gen(function* () {
      // A proof says a rule holds of every sequence. Here each sequence is asked too.
      for (const [model, api, file] of [
        [Mall, MallApi, "Mall"],
        [Shop, ShopApi, "Shop"],
        [Post, PostApi, "Parcel"],
        [Wires, WiresApi, "Wire"],
        [Tills, TillsApi, "Till"],
        [Election, ElectionApi, "Vote"],
        [Vault, VaultApi, "Vault"],
      ] as const) {
        const report = yield* Explore.report(model, {
          source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
          apis: [api],
          depth: 3,
          recheck: true,
        }).pipe(Effect.provide(NodeServices.layer));
        expect(report.disagreements, file).toEqual([]);
        expect(
          report.rules.some((rule) => rule.proved),
          file,
        ).toBe(true);
        // What it proved, it looked at in every state it reached.
        for (const rule of report.rules)
          if (rule.proved) expect(rule.states, `${file} ${rule.name}`).toBeGreaterThan(0);
      }
    }),
  300_000,
);

it.effect(
  "what holds in the end of one instance by itself holds of any number, where none reaches another",
  () =>
    Effect.gen(function* () {
      // A chore is nudged an hour after it starts and dropped a day after that: one chore by
      // itself runs out of things to do, and no chore has anything to do with another.
      const chores = yield* rules(Chores, ChoresApi, "Chore");
      expect(chores["Chores.EveryChoreIsDropped"]).toMatchObject({
        standing: "proved",
        kind: "eventually",
      });
      const solo = yield* rules(Solo, SoloApi, "Relay");
      expect(solo["Solo.NobodyIsLeftRunning"]).toMatchObject({ standing: "proved" });
    }),
  120_000,
);

it.effect(
  "a chore nobody gives up is never dropped: the rule is broken, not proved",
  () =>
    Effect.gen(function* () {
      const lingering = yield* rules(Lingering, LingeringApi, "Chore");
      expect(lingering["Lingering.EveryChoreIsDropped"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "where one instance's event sends another a command, one instance does not stand for all",
  () =>
    Effect.gen(function* () {
      // The rule is still true: it is checked as far as the search goes, and no further.
      const relay = yield* rules(Relay, RelayApi, "Relay");
      expect(relay["Relay.NobodyIsLeftRunning"]).toMatchObject({ standing: "checked" });
    }),
  120_000,
);

it.effect(
  "a rule only two instances break is not proved by one, and two break it",
  () =>
    Effect.gen(function* () {
      const source = new URL("./fixtures/Relay.model.ts", import.meta.url);
      const report = (depth: number) =>
        Verify.replayed(Spiteful, { source, apis: [SpitefulApi], depth, walks: { count: 0 } }).pipe(
          Effect.map((report) => report.rules[0]),
          Effect.provide(NodeServices.layer),
        );
      // One command reaches no sequence that breaks it, and one runner alone never would.
      expect(yield* report(1)).toMatchObject({ standing: "checked" });
      // Two runners: one finishes, and trips the rival that was done.
      expect(yield* report(3)).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a rule two instances break through a third they both reach is not proved by one",
  () =>
    Effect.gen(function* () {
      const source = new URL("./fixtures/Judge.model.ts", import.meta.url);
      const rule = (depth: number) =>
        Verify.replayed(Race, { source, apis: [RaceApi], depth, walks: { count: 0 } }).pipe(
          Effect.map((report) => report.rules[0]),
          Effect.provide(NodeServices.layer),
        );
      // One entrant gives the judge one finisher, however long it is run for.
      expect(yield* rule(1)).toMatchObject({ standing: "checked" });
      // And the search of one says why it stands for no more: it stopped where one reached another.
      const explored = yield* Explore.report(Race, { source, apis: [RaceApi], depth: 1 }).pipe(
        Effect.provide(NodeServices.layer),
      );
      expect(explored.eventually[0]?.unproved).toContain("another instance");
      // Two give it a second.
      expect(yield* rule(2)).toMatchObject({ standing: "broken" });
    }),
  // The search of one instance stops as soon as it reaches another: run on, it takes minutes.
  30_000,
);

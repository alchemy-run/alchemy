import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// Decisions that read one aggregate by several names. Two names stand for two instances, or
// for one and the same: a rule holds of a decision where it holds of both.

const Amount = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThan(1_000));

export class Filled extends Domain.Event("Filled", { amount: Schema.Int }) {}
export class Took extends Domain.Event("Took", { amount: Schema.Int }) {}
export class Gave extends Domain.Event("Gave", { amount: Schema.Int }) {}
export class Became extends Domain.Event("Became", { coins: Schema.Int }) {}
export class NotEnough extends Domain.Rejection("NotEnough", {}) {}
export class SameJar extends Domain.Rejection("SameJar", {}) {}

export class Fill extends Domain.Command("Fill", {
  input: { id: Schema.String, amount: Amount },
  events: [Filled],
  rejects: [NotEnough],
}) {}

export class Jar extends Domain.Aggregate("Jar", {
  id: Schema.String,
  state: Schema.Struct({ coins: Schema.Int }),
  initial: { coins: 0 },
  invariants: { NeverNegative: (jar) => jar.coins >= 0 },
  commands: [Fill],
  events: [Took, Gave, Became],
  keyOf: (cmd) => cmd.id,
  decide: {
    Fill: (jar, cmd) =>
      jar.coins > 1_000_000 ? new NotEnough() : [new Filled({ amount: cmd.amount })],
  },
  evolve: {
    Filled: (jar, event) => ({ coins: jar.coins + event.amount }),
    Took: (jar, event) => ({ coins: jar.coins - event.amount }),
    Gave: (jar, event) => ({ coins: jar.coins + event.amount }),
    Became: (_, event) => ({ coins: event.coins }),
  },
}) {}

const two = { from: Schema.String, to: Schema.String, amount: Amount };
const coins = (jars: ReadonlyArray<{ readonly state: { readonly coins: number } }>) =>
  jars.reduce((sum, jar) => sum + jar.state.coins, 0);

export class PourCoins extends Domain.Command("PourCoins", {
  input: two,
  events: [Took, Gave],
  rejects: [NotEnough],
}) {}
/** Says what changed: from one jar to itself, it changes nothing. */
export class Pour extends Domain.Decision(PourCoins, {
  reads: { from: Jar, to: Jar },
  keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
  decide: ({ from, to }, cmd) =>
    from.state.coins < cmd.amount
      ? new NotEnough()
      : [
          from.record(new Took({ amount: cmd.amount })),
          to.record(new Gave({ amount: cmd.amount })),
        ],
  transitions: {
    NoneIsLost: ({ before, after }) =>
      after.from.coins + after.to.coins === before.from.coins + before.to.coins,
  },
}) {}

export class SetCoins extends Domain.Command("SetCoins", {
  input: two,
  events: [Became],
  rejects: [NotEnough],
}) {}
/** Says what each jar becomes: from one jar to itself, the second is what stands. */
export class Overwrite extends Domain.Decision(SetCoins, {
  reads: { from: Jar, to: Jar },
  keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
  decide: ({ from, to }, cmd) =>
    from.state.coins < cmd.amount
      ? new NotEnough()
      : [
          from.record(new Became({ coins: from.state.coins - cmd.amount })),
          to.record(new Became({ coins: to.state.coins + cmd.amount })),
        ],
  transitions: {
    NoneIsMade: ({ before, after }) =>
      after.from.coins + after.to.coins === before.from.coins + before.to.coins,
  },
}) {}

export class SetTwoCoins extends Domain.Command("SetTwoCoins", {
  input: two,
  events: [Became],
  rejects: [NotEnough, SameJar],
}) {}
/** The same, which refuses one jar named twice. */
export class OverwriteTwo extends Domain.Decision(SetTwoCoins, {
  reads: { from: Jar, to: Jar },
  keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
  decide: ({ from, to }, cmd) =>
    from.id === to.id
      ? new SameJar()
      : from.state.coins < cmd.amount
        ? new NotEnough()
        : [
            from.record(new Became({ coins: from.state.coins - cmd.amount })),
            to.record(new Became({ coins: to.state.coins + cmd.amount })),
          ],
  transitions: {
    NoneIsMadeOfTwo: ({ before, after }) =>
      after.from.coins + after.to.coins === before.from.coins + before.to.coins,
  },
}) {}

export class ShareCoins extends Domain.Command("ShareCoins", {
  input: { from: Schema.String, one: Schema.String, other: Schema.String, amount: Amount },
  events: [Took, Gave],
  rejects: [NotEnough],
}) {}
/** Three names: any two of them, or all three, can be one jar. */
export class Share extends Domain.Decision(ShareCoins, {
  reads: { from: Jar, one: Jar, other: Jar },
  keyOf: (cmd) => ({ from: cmd.from, one: cmd.one, other: cmd.other }),
  decide: ({ from, one, other }, cmd) =>
    from.state.coins < cmd.amount * 2
      ? new NotEnough()
      : [
          from.record(new Took({ amount: cmd.amount * 2 })),
          one.record(new Gave({ amount: cmd.amount })),
          other.record(new Gave({ amount: cmd.amount })),
        ],
}) {}

export class ChargeJars extends Domain.Command("ChargeJars", {
  input: { first: Schema.String, second: Schema.String, fee: Amount },
  events: [Took],
  rejects: [NotEnough],
}) {}
/** Checks each jar for one fee: one named twice pays two. */
export class Charge extends Domain.Decision(ChargeJars, {
  reads: { first: Jar, second: Jar },
  keyOf: (cmd) => ({ first: cmd.first, second: cmd.second }),
  decide: ({ first, second }, cmd) =>
    first.state.coins < cmd.fee || second.state.coins < cmd.fee
      ? new NotEnough()
      : [first.record(new Took({ amount: cmd.fee })), second.record(new Took({ amount: cmd.fee }))],
}) {}

export class Pouring extends Domain.Model("Pouring", {
  aggregates: [Jar],
  decisions: [Pour, Share],
  invariants: {
    HoldsWhatWasFilled: (pouring) =>
      coins(pouring.Jar) ===
      pouring.Jar.flatMap((jar) =>
        jar.events.flatMap((event) => (event._tag === "Filled" ? [event.amount] : [])),
      ).reduce((sum, amount) => sum + amount, 0),
  },
}) {}
export class PouringApi extends Domain.Api("PouringApi", {
  model: Pouring,
  commands: ["Fill", "PourCoins", "ShareCoins"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Overwriting extends Domain.Model("Overwriting", {
  aggregates: [Jar],
  decisions: [Overwrite, OverwriteTwo],
}) {}
export class OverwritingApi extends Domain.Api("OverwritingApi", {
  model: Overwriting,
  commands: ["Fill", "SetCoins", "SetTwoCoins"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Charging extends Domain.Model("Charging", {
  aggregates: [Jar],
  decisions: [Charge],
}) {}
export class ChargingApi extends Domain.Api("ChargingApi", {
  model: Charging,
  commands: ["Fill", "ChargeJars"],
  views: [],
  streams: [],
  queries: [],
}) {}

type Jars = ReadonlyArray<{ readonly state: { readonly coins: number } }>;
const many = (jars: Jars) =>
  jars.reduce((sum, jar) => {
    if (jar.state.coins > 10) return sum + 1;
    return sum;
  }, 0);

/** What the jars add up to, written the ways a sum is written. */
export class Counting extends Domain.Model("Counting", {
  aggregates: [Jar],
  decisions: [Pour],
  invariants: {
    MappedIsReduced: (counting) =>
      coins(counting.Jar) ===
      counting.Jar.map((jar) => jar.state.coins).reduce((sum, one) => sum + one, 0),
    TakenAwayIsLess: (counting) =>
      counting.Jar.reduce((sum, jar) => sum - jar.state.coins, 0) === -coins(counting.Jar),
    FilledIsHeld: (counting) =>
      counting.Jar.reduce(
        (sum, jar) =>
          jar.events.reduce(
            (own, event) => (event._tag === "Filled" ? event.amount + own : own),
            0,
          ) + sum,
        0,
      ) === coins(counting.Jar),
    // Not so: a jar can hold more than ten.
    NoneHoldsMany: (counting) => many(counting.Jar) === 0,
    // Not so: the last jar is not what they add up to, and is not followed as a sum.
    TheLastIsAllThereIs: (counting) =>
      counting.Jar.reduce((_, jar) => jar.state.coins, 0) === coins(counting.Jar),
    // Not so: twice what was there is not a sum.
    DoublingIsNoSum: (counting) =>
      counting.Jar.reduce((sum, jar) => sum + sum + jar.state.coins, 0) === coins(counting.Jar),
  },
}) {}
export class CountingApi extends Domain.Api("CountingApi", {
  model: Counting,
  commands: ["Fill", "PourCoins"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Whenever a jar is filled, a coin of it is poured into the one everybody shares. */
export class Tip extends Domain.Policy("Tip", { from: Jar, on: [Filled] }) {}
export const TipLive = Tip.toLayer(
  Effect.gen(function* () {
    const pour = yield* Pour;
    return Effect.fn(function* ({ source }) {
      yield* pour
        .send(new PourCoins({ from: source.id, to: "shared", amount: 1 }))
        .pipe(Effect.catchTag("NotEnough", () => Effect.void));
    });
  }),
);

/** The decision is sent by a policy alone: what it does is found only where that is run. */
export class Tipping extends Domain.Model("Tipping", {
  aggregates: [Jar],
  decisions: [Pour],
  policies: [Tip],
  invariants: {
    TheSharedJarIsEmpty: (tipping) =>
      tipping.Jar.every((jar) => jar.id !== "shared" || jar.state.coins === 0),
    HoldsWhatWasFilled: (tipping) =>
      coins(tipping.Jar) ===
      tipping.Jar.flatMap((jar) =>
        jar.events.flatMap((event) => (event._tag === "Filled" ? [event.amount] : [])),
      ).reduce((sum, amount) => sum + amount, 0),
  },
}) {}
export class TippingApi extends Domain.Api("TippingApi", {
  model: Tipping,
  commands: ["Fill"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Wrote extends Domain.Event("Wrote", { word: Schema.String }) {}

/** Keeps the last word written on it, and how many were. */
export class Slate extends Domain.Aggregate("Slate", {
  id: Schema.String,
  state: Schema.Struct({ word: Schema.String, words: Schema.Int }),
  initial: { word: "", words: 0 },
  transitions: {
    CountsWhatIsWritten: ({ before, after, events }) =>
      after.words === before.words + events.length,
  },
  commands: [],
  events: [Wrote],
  decide: {},
  evolve: { Wrote: (slate, event) => ({ word: event.word, words: slate.words + 1 }) },
}) {}

export class WriteBoth extends Domain.Command("WriteBoth", {
  input: { left: Schema.String, right: Schema.String },
  events: [Wrote],
}) {}
/** Writes on the right one first. Where both are one slate, what the left was given stands. */
export class Write extends Domain.Decision(WriteBoth, {
  reads: { left: Slate, right: Slate },
  keyOf: (cmd) => ({ left: cmd.left, right: cmd.right }),
  decide: ({ left, right }) => [
    right.record(new Wrote({ word: "first" })),
    left.record(new Wrote({ word: "last" })),
  ],
  transitions: {
    TheLastWordStands: ({ after }) => after.left.word === "last",
    TheFirstWordStands: ({ command, after }) =>
      command.left !== command.right || after.left.word === "first",
  },
}) {}

export class Writing extends Domain.Model("Writing", {
  aggregates: [Slate],
  decisions: [Write],
}) {}

export class WritingApi extends Domain.Api("WritingApi", {
  model: Writing,
  commands: ["WriteBoth"],
  views: [],
  streams: [],
  queries: [],
}) {}

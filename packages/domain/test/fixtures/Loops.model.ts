import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100));

/** The fees a payment is charged, each in turn. */
const FEES = [1, 2, 3];

export class Charged extends Domain.Event("Charged", { amount: Amount, fee: Schema.Int }) {}
export class TooMuch extends Domain.Rejection("TooMuch") {}
export class Charge extends Domain.Command("Charge", {
  input: { id: Schema.String, amount: Amount, rush: Schema.Boolean },
  events: [Charged],
  rejects: [TooMuch],
}) {}

/**
 * A meter whose handler is written with a loop over a list, a counted loop, `continue`,
 * and a name given another value in one branch of an `if`. Each is followed by a proof:
 * a loop every turn of which is known is its turns one after another.
 */
export class Meter extends Domain.Aggregate("Meter", {
  id: Schema.String,
  state: Schema.Struct({ paid: Schema.Int, fees: Schema.Int }),
  initial: { paid: 0, fees: 0 },
  invariants: {
    /** So: every fee is above nothing, and so is what they come to. */
    FeesAreNeverBelowNothing: (meter) => meter.fees >= 0,
    /** So: a charge of a hundred pays at most six in fees, or nine in a rush. */
    FeesAreNoMoreThanWhatWasPaid: (meter) => meter.fees <= meter.paid * 9,
    /** Not so: a rush is charged a fee three times over. */
    FeesAreNoMoreThanSixACharge: (meter) => meter.fees <= meter.paid * 6,
  },
  commands: [Charge],
  keyOf: (cmd) => cmd.id,
  decide: {
    Charge: (meter, cmd) => {
      if (meter.paid + cmd.amount > 10_000) return TooMuch.make({});
      // The fees, added up: a loop over a list that is written out.
      let fee = 0;
      for (const each of FEES) {
        // The middle one is waived.
        if (each === 2) continue;
        fee += each;
      }
      // A rush is charged one more, three times: a counted loop.
      if (cmd.rush) {
        for (let turn = 0; turn < 3; turn++) fee = fee + 1;
      } else {
        fee += 2;
      }
      return [Charged.make({ amount: cmd.amount, fee })];
    },
  },
  evolve: {
    Charged: (meter, event) => ({
      paid: meter.paid + event.amount,
      fees: meter.fees + event.fee,
    }),
  },
}) {}

export class Counted extends Domain.Event("Counted", { total: Schema.Int }) {}
export class Count extends Domain.Command("Count", {
  input: { id: Schema.String, upTo: Amount },
  events: [Counted],
}) {}

/**
 * A tally whose loop ends on what a command says: how many turns it takes is not known,
 * so no proof follows it, and a search runs it.
 */
export class Tally extends Domain.Aggregate("Tally", {
  id: Schema.String,
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  invariants: {
    NeverBelowNothing: (tally) => tally.total >= 0,
  },
  commands: [Count],
  keyOf: (cmd) => cmd.id,
  decide: {
    Count: (_, cmd) => {
      let total = 0;
      for (let turn = 0; turn < cmd.upTo; turn++) total += 1;
      return [Counted.make({ total })];
    },
  },
  evolve: { Counted: (_, event) => ({ total: event.total }) },
}) {}

export class Loops extends Domain.Model("Loops", { aggregates: [Meter, Tally] }) {}

export class LoopsApi extends Domain.Api("LoopsApi", {
  model: Loops,
  commands: ["Charge", "Count"],
  views: [],
  streams: [],
  queries: [],
}) {}

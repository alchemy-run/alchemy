import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.BigInt.check(Schema.isGreaterThanBigInt(0n));

export class Counted extends Domain.Event("Counted", { cents: Schema.BigInt }) {}
export class TooLittle extends Domain.Rejection("TooLittle", {}) {}

export class PayIn extends Domain.Command("PayIn", {
  input: { id: Schema.String, amount: Amount },
  events: [Counted],
}) {}
export class PayOut extends Domain.Command("PayOut", {
  input: { id: Schema.String, amount: Amount },
  events: [Counted],
  rejects: [TooLittle],
}) {}
export class Halve extends Domain.Command("Halve", {
  input: { id: Schema.String },
  events: [Counted],
}) {}
export class Charge extends Domain.Command("Charge", {
  input: { id: Schema.String },
  events: [Counted],
}) {}

/** A jar that counts cents past what a number holds. */
export class Jar extends Domain.Aggregate("Jar", {
  id: Schema.String,
  state: Schema.Struct({ cents: Schema.BigInt }),
  initial: { cents: 0n },
  invariants: {
    NeverNegative: (jar) => jar.cents >= 0n,
    // Halving rounds toward nothing: what is left of a count of cents split in two is
    // never more than one.
    WholeAfterHalving: (jar) => jar.cents % 2n <= 1n,
  },
  commands: [PayIn, PayOut, Halve, Charge],
  keyOf: (cmd) => cmd.id,
  decide: {
    PayIn: (state, command) => [new Counted({ cents: state.cents + command.amount })],
    PayOut: (state, command) =>
      state.cents >= command.amount
        ? [new Counted({ cents: state.cents - command.amount })]
        : new TooLittle({}),
    Halve: (state) => (state.cents > 1n ? [new Counted({ cents: state.cents / 2n })] : []),
    // A fee of one cent, taken even from an empty jar.
    Charge: (state) => [new Counted({ cents: state.cents - 1n })],
  },
  evolve: { Counted: (state, event) => ({ ...state, cents: event.cents }) },
}) {}

/** The same jar, without the fee. */
export class Safe extends Domain.Aggregate("Safe", {
  id: Schema.String,
  state: Schema.Struct({ cents: Schema.BigInt }),
  initial: { cents: 0n },
  invariants: { NeverNegative: (safe) => safe.cents >= 0n },
  commands: [PayIn, PayOut, Halve],
  keyOf: (cmd) => cmd.id,
  decide: {
    PayIn: (state, command) => [new Counted({ cents: state.cents + command.amount })],
    PayOut: (state, command) =>
      state.cents >= command.amount
        ? [new Counted({ cents: state.cents - command.amount })]
        : new TooLittle({}),
    Halve: (state) => (state.cents > 1n ? [new Counted({ cents: state.cents / 2n })] : []),
  },
  evolve: { Counted: (state, event) => ({ ...state, cents: event.cents }) },
}) {}

export class Jars extends Domain.Model("Jars", { aggregates: [Jar] }) {}
export class JarsApi extends Domain.Api("JarsApi", {
  model: Jars,
  commands: ["PayIn", "PayOut", "Halve", "Charge"],
}) {}

export class Safes extends Domain.Model("Safes", { aggregates: [Safe] }) {}
export class SafesApi extends Domain.Api("SafesApi", {
  model: Safes,
  commands: ["PayIn", "PayOut", "Halve"],
}) {}

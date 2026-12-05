import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));

export class Funded extends Domain.Event("Funded", { amount: Schema.Int }) {}
export class Debited extends Domain.Event("Debited", { amount: Schema.Int }) {}
export class Credited extends Domain.Event("Credited", { amount: Schema.Int }) {}
export class WireSent extends Domain.Event("WireSent", { amount: Schema.Int }) {}
export class WireArrived extends Domain.Event("WireArrived", {}) {}

export class Short extends Domain.Rejection("Short") {}
export class NotNew extends Domain.Rejection("NotNew") {}
export class NotInFlight extends Domain.Rejection("NotInFlight") {}

export class Fund extends Domain.Command("Fund", {
  input: { id: Schema.String, amount: Amount },
  events: [Funded],
}) {}

/** A purse: money is put in by its own command, and taken and given by the two halves of a wire. */
export class Purse extends Domain.Aggregate("Purse", {
  id: Schema.String,
  state: Schema.Struct({ balance: Schema.Int }),
  initial: { balance: 0 },
  invariants: { NeverNegative: (purse) => purse.balance >= 0 },
  commands: [Fund],
  keyOf: (cmd) => cmd.id,
  events: [Debited, Credited],
  decide: {
    Fund: (_, command) => [new Funded({ amount: command.amount })],
  },
  evolve: {
    Funded: (purse, event) => ({ balance: purse.balance + event.amount }),
    Debited: (purse, event) => ({ balance: purse.balance - event.amount }),
    Credited: (purse, event) => ({ balance: purse.balance + event.amount }),
  },
}) {}

/** A wire between two purses: new, in flight with the money it carries, or arrived. */
export class Wire extends Domain.Aggregate("Wire", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("InFlight", { amount: Amount }),
    Schema.TaggedStruct("Arrived", {}),
  ]),
  initial: { _tag: "New" },
  commands: [],
  keyOf: () => "",
  events: [WireSent, WireArrived],
  decide: {},
  evolve: {
    WireSent: (_, event) => ({ _tag: "InFlight" as const, amount: event.amount }),
    WireArrived: () => ({ _tag: "Arrived" as const }),
  },
}) {}

export class SendWire extends Domain.Command("SendWire", {
  input: { wire: Schema.String, from: Schema.String, amount: Amount },
  events: [Debited, WireSent],
  rejects: [Short, NotNew],
}) {}

/** The first half: the money leaves the purse and is in flight on the wire, in one step. */
export class Send extends Domain.Decision(SendWire, {
  reads: { wire: Wire, from: Purse },
  keyOf: (cmd) => ({ wire: cmd.wire, from: cmd.from }),
  decide: ({ wire, from }, cmd) =>
    wire.state._tag !== "New"
      ? new NotNew()
      : cmd.amount > from.state.balance
        ? new Short()
        : [
            from.record(new Debited({ amount: cmd.amount })),
            wire.record(new WireSent({ amount: cmd.amount })),
          ],
}) {}

export class LandWire extends Domain.Command("LandWire", {
  input: { wire: Schema.String, to: Schema.String },
  events: [Credited, WireArrived],
  rejects: [NotInFlight],
}) {}

/** The second half: the money the wire carries is paid in, and the wire has arrived. */
export class Land extends Domain.Decision(LandWire, {
  reads: { wire: Wire, to: Purse },
  keyOf: (cmd) => ({ wire: cmd.wire, to: cmd.to }),
  decide: ({ wire, to }) =>
    wire.state._tag !== "InFlight"
      ? new NotInFlight()
      : [to.record(new Credited({ amount: wire.state.amount })), wire.record(new WireArrived({}))],
}) {}

const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

/**
 * Purses and the wires between them. A wire takes two steps, and between them
 * the money is in neither purse: the rule counts it where it is.
 */
export class Wires extends Domain.Model("Wires", {
  aggregates: [Purse, Wire],
  decisions: [Send, Land],
  invariants: {
    /** What the purses hold and what is in flight is what was put in. */
    NoMoneyIsLostInFlight: (wires) =>
      total(
        wires.Purse.map((purse) => purse.state.balance).concat(
          wires.Wire.map((wire) => (wire.state._tag === "InFlight" ? wire.state.amount : 0)),
        ),
      ) ===
      total(
        wires.Purse.flatMap((purse) =>
          purse.events.flatMap((event) => (event._tag === "Funded" ? [event.amount] : [])),
        ),
      ),
    /** True only between wires: a wire in flight has taken money no purse has been given. */
    ThePursesHoldWhatWasPutIn: (wires) =>
      total(wires.Purse.map((purse) => purse.state.balance)) ===
      total(
        wires.Purse.flatMap((purse) =>
          purse.events.flatMap((event) => (event._tag === "Funded" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

export class WiresApi extends Domain.Api("WiresApi", {
  model: Wires,
  commands: ["Fund", "SendWire", "LandWire"],
  views: [],
  streams: [],
  queries: [],
}) {}

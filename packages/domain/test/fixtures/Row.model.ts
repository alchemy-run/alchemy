// A thing passed along a row of places, each handing it to the next. What the last was
// given is what the first was: true of no one command, and only of a pass taken with all
// that follows it. A proof follows that as far as three hand-ons deep.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class HandGiven extends Domain.Event("HandGiven", { amount: Amount }) {}
export class GiveHand extends Domain.Command("GiveHand", {
  input: { id: Schema.String, amount: Amount },
  events: [HandGiven],
}) {}
export class Hand extends Domain.Aggregate("Hand", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [GiveHand],
  keyOf: (cmd) => cmd.id,
  decide: { GiveHand: (_, command) => [new HandGiven({ amount: command.amount })] },
  evolve: { HandGiven: (held, event) => ({ held: held.held + event.amount }) },
}) {}

export class SillGiven extends Domain.Event("SillGiven", { amount: Amount }) {}
export class GiveSill extends Domain.Command("GiveSill", {
  input: { id: Schema.String, amount: Amount },
  events: [SillGiven],
}) {}
export class Sill extends Domain.Aggregate("Sill", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [GiveSill],
  keyOf: (cmd) => cmd.id,
  decide: { GiveSill: (_, command) => [new SillGiven({ amount: command.amount })] },
  evolve: { SillGiven: (held, event) => ({ held: held.held + event.amount }) },
}) {}

export class LedgeGiven extends Domain.Event("LedgeGiven", { amount: Amount }) {}
export class GiveLedge extends Domain.Command("GiveLedge", {
  input: { id: Schema.String, amount: Amount },
  events: [LedgeGiven],
}) {}
export class Ledge extends Domain.Aggregate("Ledge", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [GiveLedge],
  keyOf: (cmd) => cmd.id,
  decide: { GiveLedge: (_, command) => [new LedgeGiven({ amount: command.amount })] },
  evolve: { LedgeGiven: (held, event) => ({ held: held.held + event.amount }) },
}) {}

export class ShelfGiven extends Domain.Event("ShelfGiven", { amount: Amount }) {}
export class GiveShelf extends Domain.Command("GiveShelf", {
  input: { id: Schema.String, amount: Amount },
  events: [ShelfGiven],
}) {}
export class Shelf extends Domain.Aggregate("Shelf", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [GiveShelf],
  keyOf: (cmd) => cmd.id,
  decide: { GiveShelf: (_, command) => [new ShelfGiven({ amount: command.amount })] },
  evolve: { ShelfGiven: (held, event) => ({ held: held.held + event.amount }) },
}) {}

export class RackGiven extends Domain.Event("RackGiven", { amount: Amount }) {}
export class GiveRack extends Domain.Command("GiveRack", {
  input: { id: Schema.String, amount: Amount },
  events: [RackGiven],
}) {}
export class Rack extends Domain.Aggregate("Rack", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [GiveRack],
  keyOf: (cmd) => cmd.id,
  decide: { GiveRack: (_, command) => [new RackGiven({ amount: command.amount })] },
  evolve: { RackGiven: (held, event) => ({ held: held.held + event.amount }) },
}) {}

export class LoftGiven extends Domain.Event("LoftGiven", { amount: Amount }) {}
export class GiveLoft extends Domain.Command("GiveLoft", {
  input: { id: Schema.String, amount: Amount },
  events: [LoftGiven],
}) {}
export class Loft extends Domain.Aggregate("Loft", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [GiveLoft],
  keyOf: (cmd) => cmd.id,
  decide: { GiveLoft: (_, command) => [new LoftGiven({ amount: command.amount })] },
  evolve: { LoftGiven: (held, event) => ({ held: held.held + event.amount }) },
}) {}

/** Whatever a hand is given goes on to the sill. */
export class HandToSill extends Domain.Policy("HandToSill", { from: Hand, on: [HandGiven] }) {}
export const HandToSillLive = HandToSill.toLayer(
  Effect.gen(function* () {
    const next = yield* Sill;
    return Effect.fn(function* ({ event }) {
      yield* next.send(new GiveSill({ id: "next", amount: event.amount }));
    });
  }),
);

/** Whatever a sill is given goes on to the ledge. */
export class SillToLedge extends Domain.Policy("SillToLedge", { from: Sill, on: [SillGiven] }) {}
export const SillToLedgeLive = SillToLedge.toLayer(
  Effect.gen(function* () {
    const next = yield* Ledge;
    return Effect.fn(function* ({ event }) {
      yield* next.send(new GiveLedge({ id: "next", amount: event.amount }));
    });
  }),
);

/** Whatever a ledge is given goes on to the shelf. */
export class LedgeToShelf extends Domain.Policy("LedgeToShelf", {
  from: Ledge,
  on: [LedgeGiven],
}) {}
export const LedgeToShelfLive = LedgeToShelf.toLayer(
  Effect.gen(function* () {
    const next = yield* Shelf;
    return Effect.fn(function* ({ event }) {
      yield* next.send(new GiveShelf({ id: "next", amount: event.amount }));
    });
  }),
);

/** Whatever a shelf is given goes on to the rack. */
export class ShelfToRack extends Domain.Policy("ShelfToRack", { from: Shelf, on: [ShelfGiven] }) {}
export const ShelfToRackLive = ShelfToRack.toLayer(
  Effect.gen(function* () {
    const next = yield* Rack;
    return Effect.fn(function* ({ event }) {
      yield* next.send(new GiveRack({ id: "next", amount: event.amount }));
    });
  }),
);

/** Whatever a rack is given goes on to the loft. */
export class RackToLoft extends Domain.Policy("RackToLoft", { from: Rack, on: [RackGiven] }) {}
export const RackToLoftLive = RackToLoft.toLayer(
  Effect.gen(function* () {
    const next = yield* Loft;
    return Effect.fn(function* ({ event }) {
      yield* next.send(new GiveLoft({ id: "next", amount: event.amount }));
    });
  }),
);

/** Five places: the last is three hand-ons past the first reaction. */
export class Row extends Domain.Model("Row", {
  aggregates: [Hand, Sill, Ledge, Shelf, Rack],
  policies: [HandToSill, SillToLedge, LedgeToShelf, ShelfToRack],
  invariants: {
    TheLastIsGivenNoMoreThanTheFirst: (m) =>
      total(
        m.Rack.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "RackGiven" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Hand.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "HandGiven" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

export class RowApi extends Domain.Api("RowApi", {
  model: Row,
  commands: ["GiveHand"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Six places: one hand-on more than a proof follows. */
export class LongRow extends Domain.Model("LongRow", {
  aggregates: [Hand, Sill, Ledge, Shelf, Rack, Loft],
  policies: [HandToSill, SillToLedge, LedgeToShelf, ShelfToRack, RackToLoft],
  invariants: {
    TheLastIsGivenNoMoreThanTheFirst: (m) =>
      total(
        m.Loft.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "LoftGiven" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Hand.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "HandGiven" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

export class LongRowApi extends Domain.Api("LongRowApi", {
  model: LongRow,
  commands: ["GiveHand"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(
  HandToSillLive,
  SillToLedgeLive,
  LedgeToShelfLive,
  ShelfToRackLive,
  RackToLoftLive,
);

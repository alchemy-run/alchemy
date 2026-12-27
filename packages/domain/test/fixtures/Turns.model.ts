import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class Asked extends Domain.Event("Asked", { room: Schema.String }) {}
export class Admitted extends Domain.Event("Admitted", { room: Schema.String }) {}
export class Refused extends Domain.Event("Refused", {}) {}
export class NotAsking extends Domain.Rejection("NotAsking", {}) {}

export class Ask extends Domain.Command("Ask", {
  input: { id: Schema.String, room: Schema.String },
  events: [Asked],
  rejects: [NotAsking],
}) {}
export class Admit extends Domain.Command("Admit", {
  input: { id: Schema.String },
  events: [Admitted],
  rejects: [NotAsking],
}) {}
export class Refuse extends Domain.Command("Refuse", {
  input: { id: Schema.String },
  events: [Refused],
  rejects: [NotAsking],
}) {}

/** Somebody who asks for a room, and is admitted to it or refused. */
export class Visitor extends Domain.Aggregate("Visitor", {
  id: Schema.String,
  state: Schema.Struct({
    room: Schema.String,
    is: Schema.Literals(["out", "asking", "in", "refused"]),
  }),
  initial: { room: "", is: "out" },
  commands: [Ask, Admit, Refuse],
  keyOf: (cmd) => cmd.id,
  decide: {
    Ask: (visitor, cmd) =>
      visitor.is === "out" ? [new Asked({ room: cmd.room })] : new NotAsking(),
    Admit: (visitor) =>
      visitor.is === "asking" ? [new Admitted({ room: visitor.room })] : new NotAsking(),
    Refuse: (visitor) => (visitor.is === "asking" ? [new Refused({})] : new NotAsking()),
  },
  evolve: {
    Asked: (_, event) => ({ room: event.room, is: "asking" as const }),
    Admitted: (visitor) => ({ ...visitor, is: "in" as const }),
    Refused: (visitor) => ({ ...visitor, is: "refused" as const }),
  },
}) {}

export class Taken extends Domain.Event("Taken", {}) {}

export class Take extends Domain.Command("Take", {
  input: { id: Schema.String },
  events: [Taken],
}) {}

/** A room, which counts who took it: it does not say no. */
export class Room extends Domain.Aggregate("Room", {
  id: Schema.String,
  state: Schema.Struct({ taken: Schema.Int }),
  initial: { taken: 0 },
  commands: [Take],
  keyOf: (cmd) => cmd.id,
  decide: { Take: () => [new Taken({})] },
  evolve: { Taken: (room) => ({ taken: room.taken + 1 }) },
}) {}

const doorkeeping = Effect.gen(function* () {
  const visitors = yield* Visitor;
  const rooms = yield* Room;
  return Effect.fn(function* (id: string, room: string) {
    const held = yield* rooms.get(room);
    if (held.taken > 0) {
      yield* visitors
        .send(new Refuse({ id }))
        .pipe(Effect.catchTag("NotAsking", () => Effect.void));
      return;
    }
    yield* rooms.send(new Take({ id: room }));
    yield* visitors.send(new Admit({ id })).pipe(Effect.catchTag("NotAsking", () => Effect.void));
  });
});

/**
 * One visitor at a time for each room: two who ask for one room are taken one after the
 * other, and two who ask for two rooms at once.
 */
export class Door extends Domain.Policy("Door", {
  from: Visitor,
  key: Schema.String,
  keyOf: { Asked: ({ event }) => event.room },
  on: [Asked],
}) {}

export const DoorLive = Door.toLayer(
  Effect.gen(function* () {
    const keep = yield* doorkeeping;
    return Effect.fn(function* ({ source, key }) {
      yield* keep(source.id, key);
    });
  }),
);

/** One at a time for each visitor: two who ask for one room are taken at once. */
export class Gap extends Domain.Policy("Gap", { from: Visitor, on: [Asked] }) {}

export const GapLive = Gap.toLayer(
  Effect.gen(function* () {
    const keep = yield* doorkeeping;
    return Effect.fn(function* ({ source, event }) {
      yield* keep(source.id, event.room);
    });
  }),
);

/** What `Door` and `Gap` keep: a room is taken once, however many ask for it. */
export class Doored extends Domain.Model("Doored", {
  aggregates: [Visitor, Room],
  policies: [Door],
  invariants: {
    ARoomIsTakenOnce: (doored) => doored.Room.every((room) => room.state.taken <= 1),
  },
}) {}

export class DooredApi extends Domain.Api("DooredApi", {
  model: Doored,
  commands: ["Ask"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Gapped extends Domain.Model("Gapped", {
  aggregates: [Visitor, Room],
  policies: [Gap],
  invariants: {
    ARoomIsTakenOnce: (gapped) => gapped.Room.every((room) => room.state.taken <= 1),
  },
}) {}

export class GappedApi extends Domain.Api("GappedApi", {
  model: Gapped,
  commands: ["Ask"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Two policies: each takes one room's visitors in turn, and not in turn with the other. */
export class SideDoor extends Domain.Policy("SideDoor", {
  from: Visitor,
  key: Schema.String,
  keyOf: { Asked: ({ event }) => event.room },
  on: [Asked],
}) {}

export const SideDoorLive = SideDoor.toLayer(
  Effect.gen(function* () {
    const keep = yield* doorkeeping;
    return Effect.fn(function* ({ source, key }) {
      yield* keep(source.id, key);
    });
  }),
);

export class TwoDoors extends Domain.Model("TwoDoors", {
  aggregates: [Visitor, Room],
  policies: [Door, SideDoor],
  invariants: {
    ARoomIsTakenOnce: (doors) => doors.Room.every((room) => room.state.taken <= 1),
  },
}) {}

export class TwoDoorsApi extends Domain.Api("TwoDoorsApi", {
  model: TwoDoors,
  commands: ["Ask"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** It hears from two aggregates, named in a list: whoever is admitted takes the room again. */
export class Echo extends Domain.Policy("Echo", {
  from: [Visitor, Room],
  key: Schema.String,
  keyOf: { Admitted: ({ event }) => event.room, Taken: ({ source }) => source.id },
  on: [Admitted, Taken],
}) {}

export const EchoLive = Echo.toLayer(
  Effect.gen(function* () {
    const rooms = yield* Room;
    return Effect.fn(function* ({ key, event }) {
      if (event._tag === "Admitted") yield* rooms.send(new Take({ id: key }));
    });
  }),
);

export class Echoed extends Domain.Model("Echoed", {
  aggregates: [Visitor, Room],
  policies: [Echo],
  invariants: {
    NoRoomIsTaken: (echoed) => echoed.Room.every((room) => room.state.taken === 0),
  },
}) {}

export class EchoedApi extends Domain.Api("EchoedApi", {
  model: Echoed,
  commands: ["Ask", "Admit"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** What each room has been taken for, as a view shows it. */
export class Takings extends Domain.View("Takings", {
  from: [Room],
  key: Room,
  state: Schema.Struct({ taken: Schema.Int }),
  initial: { taken: 0 },
  evolve: { Taken: (takings) => ({ taken: takings.taken + 1 }) },
}) {}

/** It takes the room it looked at, in turn for each visitor: two look before either takes. */
export class Looker extends Domain.Policy("Looker", { from: Visitor, on: [Asked] }) {}

export const LookerLive = Looker.toLayer(
  Effect.gen(function* () {
    const takings = yield* Takings;
    const rooms = yield* Room;
    return Effect.fn(function* () {
      const seen = Option.getOrUndefined(yield* takings.get(Room.ref("only")).pipe(Effect.orDie));
      if (seen === undefined) yield* rooms.send(new Take({ id: "only" }));
    });
  }),
);

export class Looked extends Domain.Model("Looked", {
  aggregates: [Visitor, Room],
  views: [Takings],
  policies: [Looker],
  invariants: {
    ARoomIsTakenOnce: (looked) => looked.Room.every((room) => room.state.taken <= 1),
  },
}) {}

export class LookedApi extends Domain.Api("LookedApi", {
  model: Looked,
  commands: ["Ask"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Freed extends Domain.Event("Freed", {}) {}
export class Lit extends Domain.Event("Lit", {}) {}
export class Light extends Domain.Command("Light", {
  input: { id: Schema.String },
  events: [Lit],
}) {}
export class Free extends Domain.Command("Free", {
  input: { id: Schema.String },
  events: [Freed],
}) {}

/** A lamp, and whoever put it out again. */
export class Lamp extends Domain.Aggregate("Lamp", {
  id: Schema.String,
  state: Schema.Struct({ lit: Schema.Boolean }),
  initial: { lit: false },
  commands: [Light, Free],
  keyOf: (cmd) => cmd.id,
  decide: { Light: () => [new Lit({})], Free: () => [new Freed({})] },
  evolve: { Lit: () => ({ lit: true }), Freed: () => ({ lit: false }) },
}) {}

/** Lights the lamp where it is out. Given its event twice, it puts out what it lit. */
export class Switch extends Domain.Policy("Switch", { from: Visitor, on: [Asked] }) {}

export const SwitchLive = Switch.toLayer(
  Effect.gen(function* () {
    const lamps = yield* Lamp;
    const rooms = yield* Room;
    return Effect.fn(function* () {
      const lamp = yield* lamps.get("lamp");
      if (lamp.lit) yield* rooms.send(new Take({ id: "dark" }));
      yield* lamps.send(lamp.lit ? new Free({ id: "lamp" }) : new Light({ id: "lamp" }));
    });
  }),
);

/** An event comes at least once, and most come once: the lamp is left lit. */
export class Switched extends Domain.Model("Switched", {
  aggregates: [Visitor, Room, Lamp],
  policies: [Switch],
  invariants: {
    NoLampIsLeftLit: (switched) => switched.Lamp.every((lamp) => !lamp.state.lit),
    NoRoomIsDark: (switched) => switched.Room.every((room) => room.id !== "dark"),
  },
}) {}

export class SwitchedApi extends Domain.Api("SwitchedApi", {
  model: Switched,
  commands: ["Ask"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Dealt extends Domain.Event("Dealt", { card: Schema.Int }) {}
export class Deal extends Domain.Command("Deal", {
  input: { id: Schema.String, card: Schema.Literals([1, 2]) },
  events: [Dealt],
}) {}

/** Deals a one, and then a two. */
export class Dealer extends Domain.Aggregate("Dealer", {
  id: Schema.String,
  state: Schema.Struct({ last: Schema.Int }),
  initial: { last: 0 },
  commands: [Deal],
  keyOf: (cmd) => cmd.id,
  decide: {
    Deal: (dealer) => (dealer.last < 2 ? [new Dealt({ card: dealer.last + 1 })] : []),
  },
  evolve: { Dealt: (_, event) => ({ last: event.card }) },
}) {}

export class Shown extends Domain.Event("Shown", { card: Schema.Int }) {}
export class Show extends Domain.Command("Show", {
  input: { id: Schema.String, card: Schema.Int },
  events: [Shown],
}) {}

/** Shows the last card it was given, and whether one ever came after a higher one. */
export class Table extends Domain.Aggregate("Table", {
  id: Schema.String,
  state: Schema.Struct({ card: Schema.Int, back: Schema.Boolean }),
  initial: { card: 0, back: false },
  commands: [Show],
  keyOf: (cmd) => cmd.id,
  decide: { Show: (_, cmd) => [new Shown({ card: cmd.card })] },
  evolve: {
    Shown: (table, event) => ({ card: event.card, back: table.back || event.card < table.card }),
  },
}) {}

/** With no key of its own, it takes what one dealer deals in order, one card at a time. */
export class Showing extends Domain.Policy("Showing", { from: Dealer, on: [Dealt] }) {}

export const ShowingLive = Showing.toLayer(
  Effect.gen(function* () {
    const tables = yield* Table;
    return Effect.fn(function* ({ source, event }) {
      yield* tables.send(new Show({ id: source.id, card: event.card }));
    });
  }),
);

/** The same, each card under a key of its own: two cards of one dealer are shown at once. */
export class Scattered extends Domain.Policy("Scattered", {
  from: Dealer,
  key: Schema.String,
  keyOf: { Dealt: ({ event }) => (event.card === 1 ? "one" : "two") },
  on: [Dealt],
}) {}

export const ScatteredLive = Scattered.toLayer(
  Effect.gen(function* () {
    const tables = yield* Table;
    return Effect.fn(function* ({ source, event }) {
      yield* tables.send(new Show({ id: source.id, card: event.card }));
    });
  }),
);

export class InOrder extends Domain.Model("InOrder", {
  aggregates: [Dealer, Table],
  policies: [Showing],
  invariants: {
    NoCardComesBack: (order) => order.Table.every((table) => !table.state.back),
  },
}) {}

export class InOrderApi extends Domain.Api("InOrderApi", {
  model: InOrder,
  commands: ["Deal"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class OutOfOrder extends Domain.Model("OutOfOrder", {
  aggregates: [Dealer, Table],
  policies: [Scattered],
  invariants: {
    NoCardComesBack: (order) => order.Table.every((table) => !table.state.back),
  },
}) {}

export class OutOfOrderApi extends Domain.Api("OutOfOrderApi", {
  model: OutOfOrder,
  commands: ["Deal"],
  views: [],
  streams: [],
  queries: [],
}) {}

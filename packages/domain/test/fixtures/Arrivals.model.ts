import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// A view that hears from two aggregates is given what each recorded in the order it did, and
// what the two recorded in any order: what it holds in the end can turn on which came first.

export class Opened extends Domain.Event("Opened", {}) {}
export class Closed extends Domain.Event("Closed", {}) {}
export class Refused extends Domain.Rejection("Refused", {}) {}

export class Open extends Domain.Command("Open", {
  input: { id: Schema.String },
  events: [Opened],
  rejects: [Refused],
}) {}
export class Close extends Domain.Command("Close", {
  input: { id: Schema.String },
  events: [Closed],
  rejects: [Refused],
}) {}

export class Shop extends Domain.Aggregate("Shop", {
  id: Schema.String,
  state: Schema.Struct({ open: Schema.Boolean }),
  initial: { open: false },
  commands: [Open, Close],
  keyOf: (cmd) => cmd.id,
  decide: {
    Open: (shop) => (shop.open ? new Refused() : [new Opened({})]),
    Close: (shop) => (shop.open ? [new Closed({})] : new Refused()),
  },
  evolve: { Opened: () => ({ open: true }), Closed: () => ({ open: false }) },
}) {}

export class Raised extends Domain.Event("Raised", {}) {}
export class Raise extends Domain.Command("Raise", {
  input: { id: Schema.String },
  events: [Raised],
  rejects: [Refused],
}) {}

export class Alarm extends Domain.Aggregate("Alarm", {
  id: Schema.String,
  state: Schema.Struct({ raised: Schema.Boolean }),
  initial: { raised: false },
  commands: [Raise],
  keyOf: (cmd) => cmd.id,
  decide: { Raise: (alarm) => (alarm.raised ? new Refused() : [new Raised({})]) },
  evolve: { Raised: () => ({ raised: true }) },
}) {}

/** Shows the last thing it heard, of the shop or its alarm. */
export class Sign extends Domain.View("Sign", {
  from: [Shop, Alarm],
  key: Shop,
  keyOf: { Raised: ({ source }) => ({ aggregate: "Shop" as const, id: source.id }) },
  state: Schema.Struct({ says: Schema.Literals(["", "open", "closed", "alarm"]) }),
  initial: { says: "" },
  evolve: {
    Opened: () => ({ says: "open" as const }),
    Closed: () => ({ says: "closed" as const }),
    Raised: () => ({ says: "alarm" as const }),
  },
}) {}

/** Keeps what it heard of each apart: which it heard first makes no difference. */
export class Board extends Domain.View("Board", {
  from: [Shop, Alarm],
  key: Shop,
  keyOf: { Raised: ({ source }) => ({ aggregate: "Shop" as const, id: source.id }) },
  state: Schema.Struct({ open: Schema.Boolean, raised: Schema.Boolean }),
  initial: { open: false, raised: false },
  evolve: {
    Opened: (board) => ({ ...board, open: true }),
    Closed: (board) => ({ ...board, open: false }),
    Raised: (board) => ({ ...board, raised: true }),
  },
}) {}

/** Hears of the shop alone: in order. */
export class Door extends Domain.View("Door", {
  from: [Shop],
  key: Shop,
  state: Schema.Struct({ open: Schema.Boolean }),
  initial: { open: false },
  evolve: { Opened: () => ({ open: true }), Closed: () => ({ open: false }) },
}) {}

export class Street extends Domain.Model("Street", {
  aggregates: [Shop, Alarm],
  views: [Sign, Board, Door],
  invariants: {
    // Raised first and heard of last, the alarm covers what the shop did after it.
    AShopThatOpenedOverItsAlarmSaysSo: (street) =>
      street.Sign.every(
        (sign) =>
          sign.state.says !== "alarm" ||
          street.Alarm.some((alarm) => alarm.id === sign.id && alarm.state.raised),
      ),
    TheBoardSaysWhichAreOpen: (street) =>
      street.Board.every(
        (board) =>
          !board.state.open || street.Shop.some((shop) => shop.id === board.id && shop.state.open),
      ),
    TheDoorSaysWhichAreOpen: (street) =>
      street.Door.every(
        (door) =>
          !door.state.open || street.Shop.some((shop) => shop.id === door.id && shop.state.open),
      ),
  },
}) {}

export class StreetApi extends Domain.Api("StreetApi", {
  model: Street,
  commands: ["Open", "Close", "Raise"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Turned extends Domain.Event("Turned", {}) {}
export class Turn extends Domain.Command("Turn", {
  input: { id: Schema.String, hall: Schema.String },
  events: [Turned],
}) {}

export class Tock extends Domain.Event("Tock", {}) {}
export class Beat extends Domain.Command("Beat", {
  input: { id: Schema.String },
  events: [Turned, Tock],
  rejects: [Refused],
}) {}

/** Turns, and then tocks: each once. */
export class Clock extends Domain.Aggregate("Clock", {
  id: Schema.String,
  state: Schema.Struct({ beats: Schema.Int }),
  initial: { beats: 0 },
  commands: [Beat],
  keyOf: (cmd) => cmd.id,
  decide: {
    Beat: (clock) => (clock.beats === 0 ? [new Turned({}), new Tock({})] : new Refused()),
  },
  evolve: { Turned: (clock) => clock, Tock: (clock) => ({ beats: clock.beats + 1 }) },
}) {}

/** One hall hears every clock: the last it heard, and how many tocks. */
export class Hall extends Domain.View("Hall", {
  from: [Clock],
  key: Schema.String,
  keyOf: { Clock: () => "hall" },
  state: Schema.Struct({ last: Schema.Literals(["", "turn", "tock"]), tocks: Schema.Int }),
  initial: { last: "", tocks: 0 },
  evolve: {
    Turned: (hall) => ({ ...hall, last: "turn" as const }),
    Tock: (hall) => ({ last: "tock" as const, tocks: hall.tocks + 1 }),
  },
}) {}

export class Halls extends Domain.Model("Halls", {
  aggregates: [Clock],
  views: [Hall],
  invariants: {
    // One clock's turn is heard before its tock, and so is every clock's: the last is a tock.
    TheLastIsATock: (halls) => halls.Hall.every((hall) => hall.state.last !== "turn"),
    TheHallHearsNoClockItHasNot: (halls) =>
      halls.Hall.every((hall) => hall.state.tocks <= halls.Clock.length),
  },
}) {}

export class HallsApi extends Domain.Api("HallsApi", {
  model: Halls,
  commands: ["Beat"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class EvacuateShop extends Domain.Command("EvacuateShop", {
  input: { id: Schema.String },
  events: [Closed, Raised],
}) {}

/** Closes the shop and raises its alarm, in one step: on two instances. */
export class Evacuate extends Domain.Decision(EvacuateShop, {
  reads: { shop: Shop, alarm: Alarm },
  keyOf: (cmd) => ({ shop: cmd.id, alarm: cmd.id }),
  decide: ({ shop, alarm }) => [shop.record(new Closed({})), alarm.record(new Raised({}))],
}) {}

export class Evacuation extends Domain.Model("Evacuation", {
  aggregates: [Shop, Alarm],
  decisions: [Evacuate],
  views: [Sign, Board],
  invariants: {
    // The alarm is recorded last, and heard of first: the sign says closed.
    AnAlarmIsWhatTheSignSays: (evacuation) =>
      evacuation.Sign.every((sign) => sign.state.says === "alarm"),
    // Nor is it always the other way round.
    ClosedIsWhatTheSignSays: (evacuation) =>
      evacuation.Sign.every((sign) => sign.state.says === "closed"),
    TheBoardSaysTheAlarmIsRaised: (evacuation) =>
      evacuation.Board.every((board) => board.state.raised),
  },
}) {}

export class EvacuationApi extends Domain.Api("EvacuationApi", {
  model: Evacuation,
  commands: ["EvacuateShop"],
  views: [],
  streams: [],
  queries: [],
}) {}

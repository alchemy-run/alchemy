// An order asks for an amount of a depot, and a policy draws it and finishes the order. A caller can hurry or finish an order while it is asked. Written first by bench/corpus/gen.ts, seed 5.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class CrateOpened extends Domain.Event("CrateOpened", { amount: Amount }) {}
export class CrateFilled extends Domain.Event("CrateFilled", { amount: Amount }) {}
export class CrateDrawn extends Domain.Event("CrateDrawn", { amount: Amount }) {}
export class CrateRefused extends Domain.Rejection("CrateRefused", {}) {}

export class OpenCrate extends Domain.Command("OpenCrate", {
  input: { id: Schema.String, amount: Amount },
  events: [CrateOpened],
  rejects: [CrateRefused],
}) {}
export class FillCrate extends Domain.Command("FillCrate", {
  input: { id: Schema.String, amount: Amount },
  events: [CrateFilled],
  rejects: [CrateRefused],
}) {}
export class DrawCrate extends Domain.Command("DrawCrate", {
  input: { id: Schema.String, amount: Amount },
  events: [CrateDrawn],
  rejects: [CrateRefused],
}) {}

export class Crate extends Domain.Aggregate("Crate", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
  ]),
  initial: { _tag: "New" },
  commands: [OpenCrate, FillCrate, DrawCrate],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenCrate: (state, command) =>
      state._tag === "New" ? [new CrateOpened({ amount: command.amount })] : new CrateRefused(),
    FillCrate: (state, command) =>
      state._tag === "Open" ? [new CrateFilled({ amount: command.amount })] : new CrateRefused(),
    DrawCrate: (state, command) =>
      state._tag === "Open" && command.amount <= state.held
        ? [new CrateDrawn({ amount: command.amount })]
        : new CrateRefused(),
  },
  evolve: {
    CrateOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    CrateFilled: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,
    CrateDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
  },
}) {}

export class DepotOpened extends Domain.Event("DepotOpened", { amount: Amount }) {}
export class DepotFilled extends Domain.Event("DepotFilled", { amount: Amount }) {}
export class DepotDrawn extends Domain.Event("DepotDrawn", { amount: Amount }) {}
export class DepotClosed extends Domain.Event("DepotClosed", {}) {}
export class DepotRefused extends Domain.Rejection("DepotRefused", {}) {}

export class OpenDepot extends Domain.Command("OpenDepot", {
  input: { id: Schema.String, amount: Amount },
  events: [DepotOpened],
  rejects: [DepotRefused],
}) {}
export class FillDepot extends Domain.Command("FillDepot", {
  input: { id: Schema.String, amount: Amount },
  events: [DepotFilled],
  rejects: [DepotRefused],
}) {}
export class DrawDepot extends Domain.Command("DrawDepot", {
  input: { id: Schema.String, amount: Amount },
  events: [DepotDrawn],
  rejects: [DepotRefused],
}) {}
export class CloseDepot extends Domain.Command("CloseDepot", {
  input: { id: Schema.String },
  events: [DepotClosed],
  rejects: [DepotRefused],
}) {}

export class Depot extends Domain.Aggregate("Depot", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
    Schema.TaggedStruct("Closed", { held: Schema.Int }),
  ]),
  initial: { _tag: "New" },
  commands: [OpenDepot, FillDepot, DrawDepot, CloseDepot],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenDepot: (state, command) =>
      state._tag === "New" ? [new DepotOpened({ amount: command.amount })] : new DepotRefused(),
    FillDepot: (state, command) =>
      state._tag === "Open" ? [new DepotFilled({ amount: command.amount })] : new DepotRefused(),
    DrawDepot: (state, command) =>
      state._tag === "Open" && command.amount <= state.held
        ? [new DepotDrawn({ amount: command.amount })]
        : new DepotRefused(),
    CloseDepot: (state) =>
      state._tag === "Open" && state.held === 0 ? [new DepotClosed({})] : new DepotRefused(),
  },
  evolve: {
    DepotOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    DepotFilled: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,
    DepotDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
    DepotClosed: (state) =>
      state._tag === "Open" ? { _tag: "Closed" as const, held: state.held } : state,
  },
}) {}

export class OrderAsked extends Domain.Event("OrderAsked", {
  from: Schema.String,
  amount: Amount,
}) {}
export class OrderFinished extends Domain.Event("OrderFinished", {}) {}
export class OrderDropped extends Domain.Event("OrderDropped", {}) {}
export class OrderHurried extends Domain.Event("OrderHurried", {}) {}
export class OrderRefused extends Domain.Rejection("OrderRefused", {}) {}

export class HurryOrder extends Domain.Command("HurryOrder", {
  input: { id: Schema.String },
  events: [OrderHurried],
  rejects: [OrderRefused],
}) {}
export class AskOrder extends Domain.Command("AskOrder", {
  input: { id: Schema.String, from: Schema.String, amount: Amount },
  events: [OrderAsked],
  rejects: [OrderRefused],
}) {}
export class FinishOrder extends Domain.Command("FinishOrder", {
  input: { id: Schema.String },
  events: [OrderFinished],
  rejects: [OrderRefused],
}) {}
export class DropOrder extends Domain.Command("DropOrder", {
  input: { id: Schema.String },
  events: [OrderDropped],
  rejects: [OrderRefused],
}) {}

export class Order extends Domain.Aggregate("Order", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Asked", {
      from: Schema.String,
      amount: Schema.Int,
      hurried: Schema.Boolean,
    }),
    Schema.TaggedStruct("Done", { amount: Schema.Int, hurried: Schema.Boolean }),
    Schema.TaggedStruct("Dropped", {}),
  ]),
  initial: { _tag: "New" },
  commands: [AskOrder, FinishOrder, DropOrder, HurryOrder],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskOrder: (state, command) =>
      state._tag === "New"
        ? [new OrderAsked({ from: command.from, amount: command.amount })]
        : new OrderRefused(),
    FinishOrder: (state) => (state._tag === "Asked" ? [new OrderFinished({})] : new OrderRefused()),
    DropOrder: (state) => (state._tag === "Asked" ? [new OrderDropped({})] : new OrderRefused()),
    HurryOrder: (state) => (state._tag === "Asked" ? [new OrderHurried({})] : new OrderRefused()),
  },
  evolve: {
    OrderAsked: (_, event) => ({
      _tag: "Asked" as const,
      from: event.from,
      amount: event.amount,
      hurried: false,
    }),
    OrderFinished: (state) =>
      state._tag === "Asked"
        ? { _tag: "Done" as const, amount: state.amount, hurried: state.hurried }
        : state,
    OrderDropped: () => ({ _tag: "Dropped" as const }),
    OrderHurried: (state) => (state._tag === "Asked" ? { ...state, hurried: true } : state),
  },
}) {}

/** Whenever a Order is asked, what it asks for is drawn, and it is finished or dropped. */
export class OrderTaker extends Domain.Policy("OrderTaker", { from: Order, on: [OrderAsked] }) {}

export const OrderTakerLive = OrderTaker.toLayer(
  Effect.gen(function* () {
    const stores = yield* Depot;
    const jobs = yield* Order;
    return Effect.fn(function* ({ source, event }) {
      const took = yield* stores.send(new DrawDepot({ id: event.from, amount: event.amount })).pipe(
        Effect.map(() => true),
        Effect.catchTag("DepotRefused", () => Effect.succeed(false)),
      );
      yield* jobs
        .send(took ? new FinishOrder({ id: source.id }) : new DropOrder({ id: source.id }))
        .pipe(Effect.catchTag("OrderRefused", () => Effect.void));
    });
  }),
);

export class Rush extends Domain.Model("Rush", {
  aggregates: [Crate, Depot, Order],
  policies: [OrderTaker],
  invariants: {
    CrateNeverOverdrawn: (m) =>
      m.Crate.every((each) => each.state._tag === "New" || each.state.held >= 0),
    CrateHoldsWhatCameIn: (m) =>
      total(m.Crate.map((each) => (each.state._tag === "New" ? 0 : each.state.held))) ===
      total(
        m.Crate.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "CrateOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Crate.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "CrateFilled" ? [event.amount] : [])),
          ),
        ) -
        total(
          m.Crate.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "CrateDrawn" ? [event.amount] : [])),
          ),
        ),
    DepotNeverOverdrawn: (m) =>
      m.Depot.every((each) => each.state._tag === "New" || each.state.held >= 0),
    DepotClosedEmpty: (m) =>
      m.Depot.every((each) => each.state._tag !== "Closed" || each.state.held === 0),
    DepotHoldsWhatCameIn: (m) =>
      total(m.Depot.map((each) => (each.state._tag === "New" ? 0 : each.state.held))) ===
      total(
        m.Depot.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "DepotOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Depot.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "DepotFilled" ? [event.amount] : [])),
          ),
        ) -
        total(
          m.Depot.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "DepotDrawn" ? [event.amount] : [])),
          ),
        ),
    DepotClosedCount: (m) =>
      m.Depot.filter((each) => each.state._tag === "Closed").length ===
      m.Depot.flatMap((each) => each.events).filter((event) => event._tag === "DepotClosed").length,
    DepotDrawsNoMoreThanFills: (m) =>
      total(
        m.Depot.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "DepotDrawn" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Depot.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "DepotOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Depot.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "DepotFilled" ? [event.amount] : [])),
          ),
        ),
    NoOrderLeftAsked: (m) => m.Order.every((each) => each.state._tag !== "Asked"),
    OrderDoneAsksSomething: (m) =>
      m.Order.every((each) => each.state._tag !== "Done" || each.state.amount > 0),
    OrderDoneWasDrawn: (m) =>
      total(m.Order.map((each) => (each.state._tag === "Done" ? each.state.amount : 0))) <=
      total(
        m.Depot.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "DepotDrawn" ? [event.amount] : [])),
        ),
      ),
    NoOrderDoneInAHurry: (m) =>
      m.Order.every((each) => each.state._tag !== "Done" || !each.state.hurried),
    OrderDoneIsWhatWasDrawn: (m) =>
      total(m.Order.map((each) => (each.state._tag === "Done" ? each.state.amount : 0))) ===
      total(
        m.Depot.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "DepotDrawn" ? [event.amount] : [])),
        ),
      ),
    OrderEndsOnce: (m) =>
      m.Order.flatMap((each) => each.events).filter((event) => event._tag === "OrderFinished")
        .length +
        m.Order.flatMap((each) => each.events).filter((event) => event._tag === "OrderDropped")
          .length <=
      m.Order.flatMap((each) => each.events).filter((event) => event._tag === "OrderAsked").length,
    OrderAskedOfAStore: (m) =>
      m.Order.every(
        (each) => each.state._tag !== "Done" || m.Depot.some((store) => store.state._tag !== "New"),
      ),
  },
}) {}

export class RushApi extends Domain.Api("RushApi", {
  model: Rush,
  commands: [
    "OpenCrate",
    "FillCrate",
    "DrawCrate",
    "OpenDepot",
    "FillDepot",
    "DrawDepot",
    "CloseDepot",
    "AskOrder",
    "HurryOrder",
    "FinishOrder",
    "DropOrder",
  ],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(OrderTakerLive);

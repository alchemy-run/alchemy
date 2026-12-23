// A ticket asks for an amount of a vat, and a saga draws it and ends the ticket. Written first by bench/corpus/gen.ts, seed 7.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class VatOpened extends Domain.Event("VatOpened", { amount: Amount }) {}
export class VatFilled extends Domain.Event("VatFilled", { amount: Amount }) {}
export class VatDrawn extends Domain.Event("VatDrawn", { amount: Amount }) {}
export class VatClosed extends Domain.Event("VatClosed", {}) {}
export class VatRefused extends Domain.Rejection("VatRefused", {}) {}

export class OpenVat extends Domain.Command("OpenVat", {
  input: { id: Schema.String, amount: Amount },
  events: [VatOpened],
  rejects: [VatRefused],
}) {}
export class FillVat extends Domain.Command("FillVat", {
  input: { id: Schema.String, amount: Amount },
  events: [VatFilled],
  rejects: [VatRefused],
}) {}
export class DrawVat extends Domain.Command("DrawVat", {
  input: { id: Schema.String, amount: Amount },
  events: [VatDrawn],
  rejects: [VatRefused],
}) {}
export class CloseVat extends Domain.Command("CloseVat", {
  input: { id: Schema.String },
  events: [VatClosed],
  rejects: [VatRefused],
}) {}

export class Vat extends Domain.Aggregate("Vat", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
    Schema.TaggedStruct("Closed", { held: Schema.Int }),
  ]),
  initial: { _tag: "New" },
  commands: [OpenVat, FillVat, DrawVat, CloseVat],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenVat: (state, command) =>
      state._tag === "New" ? [new VatOpened({ amount: command.amount })] : new VatRefused(),
    FillVat: (state, command) =>
      state._tag === "Open" ? [new VatFilled({ amount: command.amount })] : new VatRefused(),
    DrawVat: (state, command) =>
      state._tag === "Open" && command.amount <= state.held
        ? [new VatDrawn({ amount: command.amount })]
        : new VatRefused(),
    CloseVat: (state) => (state._tag === "Open" ? [new VatClosed({})] : new VatRefused()),
  },
  evolve: {
    VatOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    VatFilled: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,
    VatDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
    VatClosed: (state) =>
      state._tag === "Open" ? { _tag: "Closed" as const, held: state.held } : state,
  },
}) {}

export class TicketAsked extends Domain.Event("TicketAsked", {
  from: Schema.String,
  amount: Amount,
}) {}
export class TicketFinished extends Domain.Event("TicketFinished", {}) {}
export class TicketDropped extends Domain.Event("TicketDropped", {}) {}
export class TicketRefused extends Domain.Rejection("TicketRefused", {}) {}

export class AskTicket extends Domain.Command("AskTicket", {
  input: { id: Schema.String, from: Schema.String, amount: Amount },
  events: [TicketAsked],
  rejects: [TicketRefused],
}) {}
export class FinishTicket extends Domain.Command("FinishTicket", {
  input: { id: Schema.String },
  events: [TicketFinished],
  rejects: [TicketRefused],
}) {}
export class DropTicket extends Domain.Command("DropTicket", {
  input: { id: Schema.String },
  events: [TicketDropped],
  rejects: [TicketRefused],
}) {}

export class Ticket extends Domain.Aggregate("Ticket", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Asked", { from: Schema.String, amount: Schema.Int }),
    Schema.TaggedStruct("Done", { amount: Schema.Int }),
    Schema.TaggedStruct("Dropped", {}),
  ]),
  initial: { _tag: "New" },
  commands: [AskTicket, FinishTicket, DropTicket],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskTicket: (state, command) =>
      state._tag === "New"
        ? [new TicketAsked({ from: command.from, amount: command.amount })]
        : new TicketRefused(),
    FinishTicket: (state) =>
      state._tag === "Asked" ? [new TicketFinished({})] : new TicketRefused(),
    DropTicket: (state) => (state._tag === "Asked" ? [new TicketDropped({})] : new TicketRefused()),
  },
  evolve: {
    TicketAsked: (_, event) => ({ _tag: "Asked" as const, from: event.from, amount: event.amount }),
    TicketFinished: (state) =>
      state._tag === "Asked" ? { _tag: "Done" as const, amount: state.amount } : state,
    TicketDropped: () => ({ _tag: "Dropped" as const }),
  },
}) {}

/** Runs a Ticket: draws what it asks for, and records on it how that went. */
export class TicketRun extends Domain.Saga("TicketRun", {
  key: Schema.String,
  input: { job: Schema.String, from: Schema.String, amount: Amount },
}) {}

export const TicketRunLive = TicketRun.toLayer(
  Effect.gen(function* () {
    const stores = yield* Vat;
    const jobs = yield* Ticket;
    return Effect.fn(function* ({ job, from, amount }) {
      const took = yield* Activity.make({
        name: "draw",
        success: Schema.Boolean,
        execute: stores.send(new DrawVat({ id: from, amount })).pipe(
          Effect.map(() => true),
          Effect.catchTag("VatRefused", () => Effect.succeed(false)),
        ),
      });
      yield* Activity.make({
        name: "record",
        execute: (took
          ? jobs.send(new FinishTicket({ id: job }))
          : jobs.send(new DropTicket({ id: job }))
        ).pipe(
          Effect.asVoid,
          Effect.catchTag("TicketRefused", () => Effect.void),
        ),
      });
    });
  }),
);

export class TicketRunner extends Domain.Policy("TicketRunner", {
  from: Ticket,
  on: [TicketAsked],
}) {}

export const TicketRunnerLive = TicketRunner.toLayer(
  Effect.gen(function* () {
    const runs = yield* TicketRun;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, { job: source.id, from: event.from, amount: event.amount });
    });
  }),
);

export class Courier extends Domain.Model("Courier", {
  aggregates: [Vat, Ticket],
  policies: [TicketRunner],
  sagas: [TicketRun],
  invariants: {
    VatNeverOverdrawn: (m) =>
      m.Vat.every((each) => each.state._tag === "New" || each.state.held >= 0),
    VatClosedEmpty: (m) =>
      m.Vat.every((each) => each.state._tag !== "Closed" || each.state.held === 0),
    VatHoldsWhatCameIn: (m) =>
      total(m.Vat.map((each) => (each.state._tag === "New" ? 0 : each.state.held))) ===
      total(
        m.Vat.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "VatOpened" ? [event.amount] : [])),
        ),
      ) +
        total(
          m.Vat.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "VatFilled" ? [event.amount] : [])),
          ),
        ) -
        total(
          m.Vat.flatMap((each) =>
            each.events.flatMap((event) => (event._tag === "VatDrawn" ? [event.amount] : [])),
          ),
        ),
    VatClosedCount: (m) =>
      m.Vat.filter((each) => each.state._tag === "Closed").length ===
      m.Vat.flatMap((each) => each.events).filter((event) => event._tag === "VatClosed").length,
    NoTicketLeftAsked: (m) => m.Ticket.every((each) => each.state._tag !== "Asked"),
    TicketDoneAsksSomething: (m) =>
      m.Ticket.every((each) => each.state._tag !== "Done" || each.state.amount > 0),
    TicketDoneWasDrawn: (m) =>
      total(m.Ticket.map((each) => (each.state._tag === "Done" ? each.state.amount : 0))) <=
      total(
        m.Vat.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "VatDrawn" ? [event.amount] : [])),
        ),
      ),
    TicketDoneIsWhatWasDrawn: (m) =>
      total(m.Ticket.map((each) => (each.state._tag === "Done" ? each.state.amount : 0))) ===
      total(
        m.Vat.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "VatDrawn" ? [event.amount] : [])),
        ),
      ),
    TicketEndsOnce: (m) =>
      m.Ticket.flatMap((each) => each.events).filter((event) => event._tag === "TicketFinished")
        .length +
        m.Ticket.flatMap((each) => each.events).filter((event) => event._tag === "TicketDropped")
          .length <=
      m.Ticket.flatMap((each) => each.events).filter((event) => event._tag === "TicketAsked")
        .length,
    TicketAskedOfAStore: (m) =>
      m.Ticket.every(
        (each) => each.state._tag !== "Done" || m.Vat.some((store) => store.state._tag !== "New"),
      ),
  },
}) {}

export class CourierApi extends Domain.Api("CourierApi", {
  model: Courier,
  commands: ["OpenVat", "FillVat", "CloseVat", "AskTicket"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(TicketRunLive, TicketRunnerLive);

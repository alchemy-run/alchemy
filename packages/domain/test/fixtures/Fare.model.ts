import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

// A fare is asked for, and the saga it starts draws it from a till and then finishes the
// fare. Each rule of the model holds because of what the saga had done by the time it
// finished the fare, which no command says by itself. `NativeSagas.test.ts` writes this
// file again with one thing changed, so that a rule no longer holds, many times over.

const Amount = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1000));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class TillOpened extends Domain.Event("TillOpened", { amount: Amount }) {}
export class TillDrawn extends Domain.Event("TillDrawn", { amount: Amount }) {}
export class TillShut extends Domain.Event("TillShut", {}) {}
export class TillRefused extends Domain.Rejection("TillRefused", {}) {}

export class OpenTill extends Domain.Command("OpenTill", {
  input: { id: Schema.String, amount: Amount },
  events: [TillOpened],
  rejects: [TillRefused],
}) {}
export class DrawTill extends Domain.Command("DrawTill", {
  input: { id: Schema.String, amount: Amount },
  events: [TillDrawn],
  rejects: [TillRefused],
}) {}
export class ShutTill extends Domain.Command("ShutTill", {
  input: { id: Schema.String },
  events: [TillShut],
  rejects: [TillRefused],
}) {}

export class Till extends Domain.Aggregate("Till", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Schema.Int }),
    Schema.TaggedStruct("Shut", {}),
  ]),
  initial: { _tag: "New" },
  commands: [OpenTill, DrawTill, ShutTill],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenTill: (state, command) =>
      state._tag === "New" ? [new TillOpened({ amount: command.amount })] : new TillRefused(),
    DrawTill: (state, command) =>
      state._tag === "Open" && command.amount <= state.held
        ? [new TillDrawn({ amount: command.amount })]
        : new TillRefused(),
    ShutTill: (state) => (state._tag === "Open" ? [new TillShut({})] : new TillRefused()),
  },
  evolve: {
    TillOpened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),
    TillDrawn: (state, event) =>
      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,
    TillShut: () => ({ _tag: "Shut" as const }),
  },
}) {}

export class FareAsked extends Domain.Event("FareAsked", { from: Schema.String, amount: Amount }) {}
export class FareFinished extends Domain.Event("FareFinished", {}) {}
export class FareDropped extends Domain.Event("FareDropped", {}) {}
export class FareHurried extends Domain.Event("FareHurried", {}) {}
export class FareRefused extends Domain.Rejection("FareRefused", {}) {}

export class AskFare extends Domain.Command("AskFare", {
  input: { id: Schema.String, from: Schema.String, amount: Amount },
  events: [FareAsked],
  rejects: [FareRefused],
}) {}
export class FinishFare extends Domain.Command("FinishFare", {
  input: { id: Schema.String },
  events: [FareFinished],
  rejects: [FareRefused],
}) {}
export class DropFare extends Domain.Command("DropFare", {
  input: { id: Schema.String },
  events: [FareDropped],
  rejects: [FareRefused],
}) {}
export class HurryFare extends Domain.Command("HurryFare", {
  input: { id: Schema.String },
  events: [FareHurried],
  rejects: [FareRefused],
}) {}

export class Fare extends Domain.Aggregate("Fare", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Asked", { amount: Schema.Int, hurried: Schema.Boolean }),
    Schema.TaggedStruct("Done", { amount: Schema.Int }),
    Schema.TaggedStruct("Dropped", {}),
  ]),
  initial: { _tag: "New" },
  commands: [AskFare, FinishFare, DropFare, HurryFare],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskFare: (state, command) =>
      state._tag === "New"
        ? [new FareAsked({ from: command.from, amount: command.amount })]
        : new FareRefused(),
    FinishFare: (state) => (state._tag === "Asked" ? [new FareFinished({})] : new FareRefused()),
    DropFare: (state) => (state._tag === "Asked" ? [new FareDropped({})] : new FareRefused()),
    HurryFare: (state) => (state._tag === "Asked" ? [new FareHurried({})] : new FareRefused()),
  },
  evolve: {
    FareAsked: (_, event) => ({ _tag: "Asked" as const, amount: event.amount, hurried: false }),
    FareFinished: (state) =>
      state._tag === "Asked" ? { _tag: "Done" as const, amount: state.amount } : state,
    FareDropped: () => ({ _tag: "Dropped" as const }),
    FareHurried: (state) => (state._tag === "Asked" ? { ...state, hurried: true } : state),
  },
}) {}

export class FareRun extends Domain.Saga("FareRun", {
  key: Schema.String,
  input: { fare: Schema.String, from: Schema.String, amount: Amount },
}) {}

export const FareRunLive = FareRun.toLayer(
  Effect.gen(function* () {
    const tills = yield* Till;
    const fares = yield* Fare;
    return Effect.fn(function* ({ fare, from, amount }) {
      const took = yield* Activity.make({
        name: "draw",
        success: Schema.Boolean,
        execute: tills.send(new DrawTill({ id: from, amount })).pipe(
          Effect.map(() => true),
          Effect.catchTag("TillRefused", () => Effect.succeed(false)),
        ),
      });
      yield* Activity.make({
        name: "record",
        execute: (took
          ? fares.send(new FinishFare({ id: fare }))
          : fares.send(new DropFare({ id: fare }))
        ).pipe(
          Effect.asVoid,
          Effect.catchTag("FareRefused", () => Effect.void),
        ),
      });
    });
  }),
);

export class FareRunner extends Domain.Policy("FareRunner", { from: Fare, on: [FareAsked] }) {}

export const FareRunnerLive = FareRunner.toLayer(
  Effect.gen(function* () {
    const runs = yield* FareRun;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, { fare: source.id, from: event.from, amount: event.amount });
    });
  }),
);

export class Fares extends Domain.Model("Fares", {
  aggregates: [Till, Fare],
  policies: [FareRunner],
  sagas: [FareRun],
  invariants: {
    DoneMeansATillWasOpened: (m) =>
      m.Fare.every(
        (fare) => fare.state._tag !== "Done" || m.Till.some((till) => till.state._tag !== "New"),
      ),
    DoneWasDrawn: (m) =>
      total(m.Fare.map((fare) => (fare.state._tag === "Done" ? fare.state.amount : 0))) <=
      total(
        m.Till.flatMap((till) =>
          till.events.flatMap((event) => (event._tag === "TillDrawn" ? [event.amount] : [])),
        ),
      ),
    DoneIsWhatWasDrawn: (m) =>
      total(m.Fare.map((fare) => (fare.state._tag === "Done" ? fare.state.amount : 0))) ===
      total(
        m.Till.flatMap((till) =>
          till.events.flatMap((event) => (event._tag === "TillDrawn" ? [event.amount] : [])),
        ),
      ),
  },
  sometimes: {
    AFareIsFinished: (m) => m.Fare.some((fare) => fare.state._tag === "Done"),
  },
}) {}

export class FaresApi extends Domain.Api("FaresApi", {
  model: Fares,
  commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(FareRunLive, FareRunnerLive);

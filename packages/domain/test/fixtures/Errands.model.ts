import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

const Amount = Schema.Int.check(Schema.isGreaterThan(0));

export class Stocked extends Domain.Event("Stocked", { amount: Amount }) {}
export class Taken extends Domain.Event("Taken", { amount: Amount }) {}
export class Short extends Domain.Rejection("Short", {}) {}

export class Stock extends Domain.Command("Stock", {
  input: { id: Schema.String, amount: Amount },
  events: [Stocked],
  rejects: [],
}) {}
export class Take extends Domain.Command("Take", {
  input: { id: Schema.String, amount: Amount },
  events: [Taken],
  rejects: [Short],
}) {}

/** A shelf that gives what it holds and no more. */
export class Shelf extends Domain.Aggregate("Shelf", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [Stock, Take],
  keyOf: (cmd) => cmd.id,
  decide: {
    Stock: (_, cmd) => [new Stocked({ amount: cmd.amount })],
    Take: (shelf, cmd) =>
      cmd.amount <= shelf.held ? [new Taken({ amount: cmd.amount })] : new Short(),
  },
  evolve: {
    Stocked: (shelf, event) => ({ held: shelf.held + event.amount }),
    Taken: (shelf, event) => ({ held: shelf.held - event.amount }),
  },
}) {}

export class ErrandAsked extends Domain.Event("ErrandAsked", {
  from: Schema.String,
  amount: Amount,
}) {}
export class ErrandDone extends Domain.Event("ErrandDone", {}) {}
export class ErrandDropped extends Domain.Event("ErrandDropped", {}) {}
export class NotAsked extends Domain.Rejection("NotAsked", {}) {}

export class AskErrand extends Domain.Command("AskErrand", {
  input: { id: Schema.String, from: Schema.String, amount: Amount },
  events: [ErrandAsked],
  rejects: [NotAsked],
}) {}
export class FinishErrand extends Domain.Command("FinishErrand", {
  input: { id: Schema.String },
  events: [ErrandDone],
  rejects: [NotAsked],
}) {}
export class DropErrand extends Domain.Command("DropErrand", {
  input: { id: Schema.String },
  events: [ErrandDropped],
  rejects: [NotAsked],
}) {}

/** Something asked for, until it is done or dropped. A caller can finish one by hand. */
export class Errand extends Domain.Aggregate("Errand", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Asked", {}),
    Schema.TaggedStruct("Done", {}),
    Schema.TaggedStruct("Dropped", {}),
  ]),
  initial: { _tag: "New" },
  commands: [AskErrand, FinishErrand, DropErrand],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskErrand: (errand, cmd) =>
      errand._tag === "New"
        ? [new ErrandAsked({ from: cmd.from, amount: cmd.amount })]
        : new NotAsked(),
    FinishErrand: (errand) => (errand._tag === "Asked" ? [new ErrandDone({})] : new NotAsked()),
    DropErrand: (errand) => (errand._tag === "Asked" ? [new ErrandDropped({})] : new NotAsked()),
  },
  evolve: {
    ErrandAsked: () => ({ _tag: "Asked" as const }),
    ErrandDone: () => ({ _tag: "Done" as const }),
    ErrandDropped: () => ({ _tag: "Dropped" as const }),
  },
}) {}

/** Takes what an errand asks for, and finishes it or drops it: either way it has its say. */
export class Runner extends Domain.Policy("Runner", { from: Errand, on: [ErrandAsked] }) {}

export const RunnerLive = Runner.toLayer(
  Effect.gen(function* () {
    const shelves = yield* Shelf;
    const errands = yield* Errand;
    return Effect.fn(function* ({ source, event }) {
      const took = yield* shelves.send(new Take({ id: event.from, amount: event.amount })).pipe(
        Effect.map(() => true),
        Effect.catchTag("Short", () => Effect.succeed(false)),
      );
      yield* errands
        .send(took ? new FinishErrand({ id: source.id }) : new DropErrand({ id: source.id }))
        .pipe(Effect.catchTag("NotAsked", () => Effect.void));
    });
  }),
);

/** The same, and it says nothing to an errand whose shelf was short. */
export class Shirker extends Domain.Policy("Shirker", { from: Errand, on: [ErrandAsked] }) {}

export const ShirkerLive = Shirker.toLayer(
  Effect.gen(function* () {
    const shelves = yield* Shelf;
    const errands = yield* Errand;
    return Effect.fn(function* ({ source, event }) {
      const took = yield* shelves.send(new Take({ id: event.from, amount: event.amount })).pipe(
        Effect.map(() => true),
        Effect.catchTag("Short", () => Effect.succeed(false)),
      );
      if (!took) return;
      yield* errands
        .send(new FinishErrand({ id: source.id }))
        .pipe(Effect.catchTag("NotAsked", () => Effect.void));
    });
  }),
);

/** Runs one errand: takes what it asks for, and records on it how that went. */
export class ErrandRun extends Domain.Saga("ErrandRun", {
  key: Schema.String,
  input: { errand: Schema.String, from: Schema.String, amount: Amount },
}) {}

export const ErrandRunLive = ErrandRun.toLayer(
  Effect.gen(function* () {
    const shelves = yield* Shelf;
    const errands = yield* Errand;
    return Effect.fn(function* ({ errand, from, amount }) {
      const took = yield* Activity.make({
        name: "take",
        success: Schema.Boolean,
        execute: shelves.send(new Take({ id: from, amount })).pipe(
          Effect.map(() => true),
          Effect.catchTag("Short", () => Effect.succeed(false)),
        ),
      });
      yield* Activity.make({
        name: "record",
        execute: (took
          ? errands.send(new FinishErrand({ id: errand }))
          : errands.send(new DropErrand({ id: errand }))
        ).pipe(
          Effect.asVoid,
          Effect.catchTag("NotAsked", () => Effect.void),
        ),
      });
    });
  }),
);

/** Hands each errand asked to a run of its own. */
export class Starter extends Domain.Policy("Starter", { from: Errand, on: [ErrandAsked] }) {}

export const StarterLive = Starter.toLayer(
  Effect.gen(function* () {
    const runs = yield* ErrandRun;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, { errand: source.id, from: event.from, amount: event.amount });
    });
  }),
);

/** Every errand ends: its runner finishes it or drops it, whatever a caller does meanwhile. */
export class Errands extends Domain.Model("Errands", {
  aggregates: [Shelf, Errand],
  policies: [Runner],
  invariants: {
    NoErrandLeftAsked: (m) => m.Errand.every((each) => each.state._tag !== "Asked"),
  },
}) {}

/** An errand whose shelf was short is left asked for ever. */
export class Stalled extends Domain.Model("Stalled", {
  aggregates: [Shelf, Errand],
  policies: [Shirker],
  invariants: {
    NoErrandLeftAsked: (m) => m.Errand.every((each) => each.state._tag !== "Asked"),
  },
}) {}

/** Every errand ends: the run it is handed to finishes it or drops it. */
export class Handed extends Domain.Model("Handed", {
  aggregates: [Shelf, Errand],
  policies: [Starter],
  sagas: [ErrandRun],
  invariants: {
    NoErrandLeftAsked: (m) => m.Errand.every((each) => each.state._tag !== "Asked"),
  },
}) {}

export class HandedApi extends Domain.Api("HandedApi", {
  model: Handed,
  commands: ["Stock", "AskErrand", "FinishErrand"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class ErrandsApi extends Domain.Api("ErrandsApi", {
  model: Errands,
  commands: ["Stock", "AskErrand", "FinishErrand"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class StalledApi extends Domain.Api("StalledApi", {
  model: Stalled,
  commands: ["Stock", "AskErrand", "FinishErrand"],
  views: [],
  streams: [],
  queries: [],
}) {}

/**
 * Drops an errand unless an effect written inside the reaction gives something. It always
 * does, so the errand is left asked. The reaction also says what it is doing, which
 * changes nothing. A proof that does not follow the effect inside says so: it may not
 * take it for nothing done, as it takes what is only said, and go on to the drop.
 */
export class Idler extends Domain.Policy("Idler", { from: Errand, on: [ErrandAsked] }) {}

export const IdlerLive = Idler.toLayer(
  Effect.gen(function* () {
    const errands = yield* Errand;
    return Effect.fn(function* ({ source }) {
      yield* Effect.logInfo("asked", source.id);
      const busy = yield* Effect.gen(function* () {
        return [source.id];
      });
      if (busy) return;
      yield* errands
        .send(new DropErrand({ id: source.id }))
        .pipe(Effect.catchTag("NotAsked", () => Effect.void));
    });
  }),
);

/** An errand is left asked for ever: the one who would drop it never does. */
export class Idle extends Domain.Model("Idle", {
  aggregates: [Shelf, Errand],
  policies: [Idler],
  invariants: {
    NoErrandLeftAsked: (m) => m.Errand.every((each) => each.state._tag !== "Asked"),
  },
}) {}

export class IdleApi extends Domain.Api("IdleApi", {
  model: Idle,
  commands: ["AskErrand"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** `Runner`, saying what it does as it goes: the errand ends as it did, and is proved to. */
export class Crier extends Domain.Policy("Crier", { from: Errand, on: [ErrandAsked] }) {}

export const CrierLive = Crier.toLayer(
  Effect.gen(function* () {
    const shelves = yield* Shelf;
    const errands = yield* Errand;
    return Effect.fn(function* ({ source, event }) {
      yield* Effect.logInfo("asked", source.id);
      const took = yield* shelves.send(new Take({ id: event.from, amount: event.amount })).pipe(
        Effect.map(() => true),
        Effect.catchTag("Short", () => Effect.succeed(false)),
      );
      yield* Effect.annotateCurrentSpan("took", took);
      yield* errands
        .send(took ? new FinishErrand({ id: source.id }) : new DropErrand({ id: source.id }))
        .pipe(Effect.catchTag("NotAsked", () => Effect.void));
    });
  }),
);

export class Cried extends Domain.Model("Cried", {
  aggregates: [Shelf, Errand],
  policies: [Crier],
  invariants: {
    NoErrandLeftAsked: (m) => m.Errand.every((each) => each.state._tag !== "Asked"),
  },
}) {}

export class CriedApi extends Domain.Api("CriedApi", {
  model: Cried,
  commands: ["Stock", "AskErrand", "FinishErrand"],
  views: [],
  streams: [],
  queries: [],
}) {}

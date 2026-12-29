import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class Called extends Domain.Event("Called", { amount: Amount }) {}
export class Echoed extends Domain.Event("Echoed", { amount: Schema.Int }) {}

export class Call extends Domain.Command("Call", {
  input: { id: Schema.String, amount: Amount },
  events: [Called],
}) {}
export class Answer extends Domain.Command("Answer", {
  input: { id: Schema.String },
  events: [Echoed],
}) {}

/** A well: it keeps the last thing called into it, and answers with whatever that is by then. */
export class Well extends Domain.Aggregate("Well", {
  id: Schema.String,
  state: Schema.Struct({ last: Schema.Int }),
  initial: { last: 0 },
  commands: [Call, Answer],
  keyOf: (cmd) => cmd.id,
  decide: {
    Call: (_, command) => [new Called({ amount: command.amount })],
    Answer: (well) => [new Echoed({ amount: well.last })],
  },
  evolve: {
    Called: (_, event) => ({ last: event.amount }),
    Echoed: (well) => well,
  },
}) {}

/** Whenever a well is called into, it is asked to answer. */
export class Listen extends Domain.Policy("Listen", { from: Well, on: [Called] }) {}

export const ListenLive = Listen.toLayer(
  Effect.gen(function* () {
    const wells = yield* Well;
    return Effect.fn(function* ({ source }) {
      yield* wells.send(new Answer({ id: source.id }));
    });
  }),
);

export class Poured extends Domain.Event("Poured", { amount: Amount }) {}
export class Caught extends Domain.Event("Caught", { amount: Amount }) {}

export class Pour extends Domain.Command("Pour", {
  input: { id: Schema.String, amount: Amount },
  events: [Poured],
}) {}
export class Catch extends Domain.Command("Catch", {
  input: { id: Schema.String, amount: Amount },
  events: [Caught],
}) {}

/** A jug: what is poured from it is caught in a basin. */
export class Jug extends Domain.Aggregate("Jug", {
  id: Schema.String,
  state: Schema.Struct({ poured: Schema.Int }),
  initial: { poured: 0 },
  commands: [Pour],
  keyOf: (cmd) => cmd.id,
  decide: { Pour: (_, command) => [new Poured({ amount: command.amount })] },
  evolve: { Poured: (jug, event) => ({ poured: jug.poured + event.amount }) },
}) {}

export class Basin extends Domain.Aggregate("Basin", {
  id: Schema.String,
  state: Schema.Struct({ caught: Schema.Int }),
  initial: { caught: 0 },
  commands: [Catch],
  keyOf: (cmd) => cmd.id,
  decide: { Catch: (_, command) => [new Caught({ amount: command.amount })] },
  evolve: { Caught: (basin, event) => ({ caught: basin.caught + event.amount }) },
}) {}

/** Whenever a jug is poured from, the basin catches what was poured. */
export class Spill extends Domain.Policy("Spill", { from: Jug, on: [Poured] }) {}

export const SpillLive = Spill.toLayer(
  Effect.gen(function* () {
    const basins = yield* Basin;
    return Effect.fn(function* ({ event }) {
      yield* basins.send(new Catch({ id: "house", amount: event.amount }));
    });
  }),
);

/**
 * A second call can land before the first is answered, and then both answers are the
 * second: what was echoed is not what was called. Taken as one step with its answer, each
 * call would keep the rule.
 */
export class Echoes extends Domain.Model("Echoes", {
  aggregates: [Well, Jug, Basin],
  policies: [Listen, Spill],
  invariants: {
    // Kept by a pour taken with what reacts to it, though a call is no step with its answer.
    CaughtNoMoreThanPoured: (m) =>
      total(
        m.Basin.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Caught" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Jug.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Poured" ? [event.amount] : [])),
        ),
      ),
    EchoedIsWhatWasCalled: (m) =>
      total(
        m.Well.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Echoed" ? [event.amount] : [])),
        ),
      ) ===
      total(
        m.Well.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Called" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

export class EchoesApi extends Domain.Api("EchoesApi", {
  model: Echoes,
  commands: ["Call", "Pour"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(ListenLive, SpillLive);

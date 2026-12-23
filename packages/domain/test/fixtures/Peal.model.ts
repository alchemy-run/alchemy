import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class Rung extends Domain.Event("Rung", { amount: Amount }) {}
export class Chimed extends Domain.Event("Chimed", { amount: Schema.Int }) {}

export class Ring extends Domain.Command("Ring", {
  input: { id: Schema.String, amount: Amount },
  events: [Rung],
}) {}
export class Chime extends Domain.Command("Chime", {
  input: { id: Schema.String },
  events: [Chimed],
}) {}

/** A bell: it adds up what it was rung by, and chimes by twice that, less two. */
export class Bell extends Domain.Aggregate("Bell", {
  id: Schema.String,
  state: Schema.Struct({ rung: Schema.Int }),
  initial: { rung: 0 },
  commands: [Ring, Chime],
  keyOf: (cmd) => cmd.id,
  decide: {
    Ring: (_, command) => [new Rung({ amount: command.amount })],
    Chime: (bell) => [new Chimed({ amount: 2 * bell.rung - 2 })],
  },
  evolve: {
    Rung: (bell, event) => ({ rung: bell.rung + event.amount }),
    Chimed: (bell) => bell,
  },
}) {}

/** Chimes one bell, once. */
export class Peal extends Domain.Saga("Peal", {
  key: Schema.String,
  input: { bell: Schema.String },
}) {}

export const PealLive = Peal.toLayer(
  Effect.gen(function* () {
    const bells = yield* Bell;
    return Effect.fn(function* ({ bell }) {
      yield* Activity.make({
        name: "chime",
        execute: bells.send(new Chime({ id: bell })).pipe(Effect.asVoid),
      });
    });
  }),
);

/** Whenever a bell is rung, its peal is started. Its handler is one only a search runs. */
export class Hear extends Domain.Policy("Hear", { from: Bell, on: [Rung] }) {}

export const HearLive = Hear.toLayer(
  Effect.gen(function* () {
    const peals = yield* Peal;
    return Effect.fn(function* ({ source, event }) {
      if (event.amount % 1 === 0) yield* peals.start(source, { bell: source.id });
    });
  }),
);

/**
 * Rung once, a bell chimes by no more than it was rung by. Rung twice before its one peal
 * gets to it, it chimes by more. The chime is sent by a saga that a policy no proof follows
 * starts, so it is a step of its own, on a bell rung by anything.
 */
export class Belfry extends Domain.Model("Belfry", {
  aggregates: [Bell],
  policies: [Hear],
  sagas: [Peal],
  invariants: {
    ChimedNoMoreThanRung: (m) =>
      total(
        m.Bell.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Chimed" ? [event.amount] : [])),
        ),
      ) <=
      total(
        m.Bell.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Rung" ? [event.amount] : [])),
        ),
      ),
  },
}) {}

export class BelfryApi extends Domain.Api("BelfryApi", {
  model: Belfry,
  commands: ["Ring"],
  views: [],
  streams: [],
  queries: [],
}) {}

export const Live = Layer.mergeAll(PealLive, HearLive);

import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Added extends Domain.Event("Added", {}) {}
export class Add extends Domain.Command("Add", {
  input: { id: Schema.String, twice: Schema.Boolean },
  events: [Added],
}) {}

/** Keeps the number of the last event it recorded, and whose it was. */
export class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Struct({ version: Schema.Int, counted: Schema.Int, stream: Schema.String }),
  initial: { version: 0, counted: 0, stream: "" },
  commands: [Add],
  keyOf: (command) => command.id,
  invariants: {
    /** Each event of a command has a number of its own, the first of all being one. */
    TheLastIsHowMany: (counter) => counter.version === counter.counted,
    /** False of the second event. */
    NeverTwo: (counter) => counter.version !== 2,
  },
  decide: {
    Add: (_, { twice }) => (twice ? [new Added({}), new Added({})] : [new Added({})]),
  },
  evolve: {
    Added: (counter, _event, { seq, stream }) => ({
      version: seq,
      counted: counter.counted + 1,
      stream,
    }),
  },
}) {}

export class Counters extends Domain.Model("Counters", {
  aggregates: [Counter],
  sometimes: {
    First: ({ Counter }) => Counter.some(({ state }) => state.version === 1),
    Named: ({ Counter }) => Counter.some(({ id, state }) => state.stream === `Counter/${id}`),
  },
}) {}

export class CountersApi extends Domain.Api("CountersApi", {
  model: Counters,
  commands: ["Add"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** What a view is told an event's number is. */
export class Latest extends Domain.View("Latest", {
  from: [Counter],
  key: Counter,
  state: Schema.Struct({ seq: Schema.Int }),
  initial: { seq: 0 },
  evolve: { Added: (_, _event, { envelope }) => ({ seq: envelope.seq }) },
}) {}

export class Watched extends Domain.Model("Watched", {
  aggregates: [Counter],
  views: [Latest],
  invariants: {
    /** False once anything is recorded. */
    NeverNumbered: (watched) =>
      watched.Latest.every((latest) => latest.state.seq === undefined || latest.state.seq === 0),
  },
}) {}

export class WatchedApi extends Domain.Api("WatchedApi", {
  model: Watched,
  commands: ["Add"],
  views: [],
  streams: [],
  queries: [],
}) {}

/**
 * The shapes the latency and throughput benchmarks run on. Each is one
 * aggregate that counts ticks, and differs only in where its events go: what
 * a command waits for under `consistency: "strong"`, and what delivery feeds.
 *
 * - `Bare`: no view;
 * - `One`: one view, keyed by the aggregate;
 * - `Four`: four views, keyed by the aggregate;
 * - `Chain`: a view fed by a view, keyed by the aggregate;
 * - `Shared`: one view keyed by a group many instances share;
 * - `Spread`: one view that routes each event to four keys of its own;
 * - `Logged`: a projection, keyed by the aggregate, appending to a stream;
 * - `Lagged`: a projection, keyed by the aggregate, appending how long after
 *   its commit each event reached it, by the server's clocks (`lag.ts`).
 */
import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const count = {
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
} as const;
const tick = (state: { readonly count: number }) => ({ count: state.count + 1 });

export class BareTicked extends Domain.Event("BareTicked", {}) {}
export class TickBare extends Domain.Command("TickBare", {
  input: { id: Schema.String },
  events: [BareTicked],
}) {}
export class Bare extends Domain.Aggregate("Bare", {
  id: Schema.String,
  ...count,
  commands: [TickBare],
  keyOf: (command) => command.id,
  decide: { TickBare: () => [new BareTicked({})] },
  evolve: { BareTicked: tick },
}) {}

export class OneTicked extends Domain.Event("OneTicked", {}) {}
export class TickOne extends Domain.Command("TickOne", {
  input: { id: Schema.String },
  events: [OneTicked],
}) {}
export class One extends Domain.Aggregate("One", {
  id: Schema.String,
  ...count,
  commands: [TickOne],
  keyOf: (command) => command.id,
  decide: { TickOne: () => [new OneTicked({})] },
  evolve: { OneTicked: tick },
}) {}
export class OneView extends Domain.View("OneView", {
  from: [One],
  key: One,
  ...count,
  evolve: { OneTicked: tick },
}) {}

export class FourTicked extends Domain.Event("FourTicked", {}) {}
export class TickFour extends Domain.Command("TickFour", {
  input: { id: Schema.String },
  events: [FourTicked],
}) {}
export class Four extends Domain.Aggregate("Four", {
  id: Schema.String,
  ...count,
  commands: [TickFour],
  keyOf: (command) => command.id,
  decide: { TickFour: () => [new FourTicked({})] },
  evolve: { FourTicked: tick },
}) {}
export class FourA extends Domain.View("FourA", {
  from: [Four],
  key: Four,
  ...count,
  evolve: { FourTicked: tick },
}) {}
export class FourB extends Domain.View("FourB", {
  from: [Four],
  key: Four,
  ...count,
  evolve: { FourTicked: tick },
}) {}
export class FourC extends Domain.View("FourC", {
  from: [Four],
  key: Four,
  ...count,
  evolve: { FourTicked: tick },
}) {}
export class FourD extends Domain.View("FourD", {
  from: [Four],
  key: Four,
  ...count,
  evolve: { FourTicked: tick },
}) {}

export class ChainTicked extends Domain.Event("ChainTicked", {}) {}
export class TickChain extends Domain.Command("TickChain", {
  input: { id: Schema.String },
  events: [ChainTicked],
}) {}
export class Chain extends Domain.Aggregate("Chain", {
  id: Schema.String,
  ...count,
  commands: [TickChain],
  keyOf: (command) => command.id,
  decide: { TickChain: () => [new ChainTicked({})] },
  evolve: { ChainTicked: tick },
}) {}
/** Passes every tick on to {@link ChainSecond}. */
export class ChainFirst extends Domain.View("ChainFirst", {
  from: [Chain],
  key: Chain,
  ...count,
  evolve: { ChainTicked: tick },
}) {}
export class ChainSecond extends Domain.View("ChainSecond", {
  from: [ChainFirst],
  key: Chain,
  ...count,
  evolve: { ChainTicked: tick },
}) {}

export class SharedTicked extends Domain.Event("SharedTicked", { group: Schema.String }) {}
export class TickShared extends Domain.Command("TickShared", {
  input: { id: Schema.String, group: Schema.String },
  events: [SharedTicked],
}) {}
export class Shared extends Domain.Aggregate("Shared", {
  id: Schema.String,
  ...count,
  commands: [TickShared],
  keyOf: (command) => command.id,
  decide: { TickShared: (_, command) => [new SharedTicked({ group: command.group })] },
  evolve: { SharedTicked: tick },
}) {}
/** One count per group, fed by every instance in it. */
export class SharedByGroup extends Domain.View("SharedByGroup", {
  from: [Shared],
  key: Schema.String,
  keyOf: { Shared: ({ event }) => event.group },
  ...count,
  evolve: { SharedTicked: tick },
}) {}

export class SpreadTicked extends Domain.Event("SpreadTicked", {}) {}
export class TickSpread extends Domain.Command("TickSpread", {
  input: { id: Schema.String },
  events: [SpreadTicked],
}) {}
export class Spread extends Domain.Aggregate("Spread", {
  id: Schema.String,
  ...count,
  commands: [TickSpread],
  keyOf: (command) => command.id,
  decide: { TickSpread: () => [new SpreadTicked({})] },
  evolve: { SpreadTicked: tick },
}) {}
/** The keys {@link SpreadView} routes an instance's ticks to. */
export const spreadKeys = (id: string) => ["a", "b", "c", "d"].map((route) => `${id}.${route}`);
/** Each tick counted on four keys: `<id>.a` to `<id>.d`. */
export class SpreadView extends Domain.View("SpreadView", {
  from: [Spread],
  key: Schema.String,
  keyOf: {
    SpreadTicked: {
      a: ({ source }) => `${source.id}.a`,
      b: ({ source }) => `${source.id}.b`,
      c: ({ source }) => `${source.id}.c`,
      d: ({ source }) => `${source.id}.d`,
    },
  },
  ...count,
  evolve: { SpreadTicked: { a: tick, b: tick, c: tick, d: tick } },
}) {}

export class LoggedTicked extends Domain.Event("LoggedTicked", {}) {}
export class TickLogged extends Domain.Command("TickLogged", {
  input: { id: Schema.String },
  events: [LoggedTicked],
}) {}
export class Logged extends Domain.Aggregate("Logged", {
  id: Schema.String,
  ...count,
  commands: [TickLogged],
  keyOf: (command) => command.id,
  decide: { TickLogged: () => [new LoggedTicked({})] },
  evolve: { LoggedTicked: tick },
}) {}
export class LogLine extends Domain.Event("LogLine", {}) {}
/** One line per tick, per instance. */
export class LoggedLog extends Domain.Stream("LoggedLog", {
  key: Logged,
  entries: [LogLine],
}) {}
export class LoggedWriter extends Domain.Projection("LoggedWriter", {
  from: [Logged],
  key: Logged,
  on: [LoggedTicked],
  writes: [LoggedLog],
}) {}
export const LoggedWriterLive = LoggedWriter.toLayer(
  Effect.gen(function* () {
    const log = yield* LoggedLog;
    return Effect.fn(function* (batch) {
      for (const input of batch) yield* log.append(input, new LogLine({}));
    });
  }),
);

export class LaggedTicked extends Domain.Event("LaggedTicked", {}) {}
export class TickLagged extends Domain.Command("TickLagged", {
  input: { id: Schema.String },
  events: [LaggedTicked],
}) {}
export class Lagged extends Domain.Aggregate("Lagged", {
  id: Schema.String,
  ...count,
  commands: [TickLagged],
  keyOf: (command) => command.id,
  decide: { TickLagged: () => [new LaggedTicked({})] },
  evolve: { LaggedTicked: tick },
}) {}
/** How long after its commit an event reached {@link LagMeter}, in milliseconds. */
export class LagSample extends Domain.Event("LagSample", { ms: Schema.Number }) {}
/** One sample per tick, per instance. */
export class LagLog extends Domain.Stream("LagLog", {
  key: Lagged,
  entries: [LagSample],
}) {}
/**
 * Delivery lag, measured where it ends: when a run of inputs reaches the
 * projection, each is timed against its envelope's commit time. Both times
 * are the server's, so no client's clock or round trip is in it.
 */
export class LagMeter extends Domain.Projection("LagMeter", {
  from: [Lagged],
  key: Lagged,
  on: [LaggedTicked],
  writes: [LagLog],
}) {}
export const LagMeterLive = LagMeter.toLayer(
  Effect.gen(function* () {
    const lags = yield* LagLog;
    return Effect.fn(function* (batch) {
      const now = yield* Clock.currentTimeMillis;
      for (const input of batch) {
        const ms = now - DateTime.toEpochMillis(input.envelope.at);
        yield* lags.append(input, new LagSample({ ms }));
      }
    });
  }),
);

export const latencyAggregates = [Bare, One, Four, Chain, Shared, Spread, Logged, Lagged] as const;
export const latencyViews = [
  OneView,
  FourA,
  FourB,
  FourC,
  FourD,
  ChainFirst,
  ChainSecond,
  SharedByGroup,
  SpreadView,
] as const;
export const latencyProjections = [LoggedWriter, LagMeter] as const;
export const latencyStreams = [LoggedLog, LagLog] as const;

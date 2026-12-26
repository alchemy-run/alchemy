import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class RunnerStarted extends Domain.Event("RunnerStarted", { rival: Schema.String }) {}
export class RunnerFinished extends Domain.Event("RunnerFinished", { rival: Schema.String }) {}
export class RunnerCheered extends Domain.Event("RunnerCheered", {}) {}

export class AlreadyRunning extends Domain.Rejection("AlreadyRunning", {}) {}

export class Start extends Domain.Command("Start", {
  input: { id: Schema.String, rival: Schema.String },
  events: [RunnerStarted],
  rejects: [AlreadyRunning],
}) {}

export class Finish extends Domain.Command("Finish", {
  input: { id: Schema.String },
  events: [RunnerFinished],
}) {}

export class Cheer extends Domain.Command("Cheer", {
  input: { id: Schema.String },
  events: [RunnerCheered],
}) {}

export class RunnerTripped extends Domain.Event("RunnerTripped", {}) {}

/** Send a runner that was done back out, with nothing to bring it home. */
export class Trip extends Domain.Command("Trip", {
  input: { id: Schema.String },
  events: [RunnerTripped],
}) {}

/** A runner: started against a rival, and finished an hour later. */
export class Runner extends Domain.Aggregate("Runner", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Running", { rival: Schema.String }),
    Schema.TaggedStruct("Done", {}),
  ]),
  initial: { _tag: "New" },
  commands: [Start, Finish, Cheer, Trip],
  keyOf: (cmd) => cmd.id,
  decide: {
    Start: (runner, command) =>
      runner._tag === "New" ? [new RunnerStarted({ rival: command.rival })] : new AlreadyRunning(),
    Finish: (runner) =>
      runner._tag === "Running" ? [new RunnerFinished({ rival: runner.rival })] : [],
    Cheer: (runner) => (runner._tag === "Running" ? [new RunnerCheered({})] : []),
    Trip: (runner) => (runner._tag === "Done" ? [new RunnerTripped({})] : []),
  },
  evolve: {
    RunnerStarted: (_, event) => ({ _tag: "Running" as const, rival: event.rival }),
    RunnerFinished: () => ({ _tag: "Done" as const }),
    RunnerCheered: (runner) => runner,
    RunnerTripped: () => ({ _tag: "Running" as const, rival: "" }),
  },
}) {}

/** Whenever a runner starts, it finishes in an hour. */
export class Pace extends Domain.Policy("Pace", { from: Runner, on: [RunnerStarted] }) {}

export const PaceLive = Pace.toLayer(
  Effect.gen(function* () {
    const runners = yield* Runner;
    return Effect.fn(function* ({ source }) {
      yield* runners.schedule(new Finish({ id: source.id }), { after: "1 hour" });
    });
  }),
);

/** Whenever a runner finishes, its rival is cheered on: one runner's event, another's command. */
export class Fans extends Domain.Policy("Fans", { from: Runner, on: [RunnerFinished] }) {}

export const FansLive = Fans.toLayer(
  Effect.gen(function* () {
    const runners = yield* Runner;
    return Effect.fn(function* ({ event }) {
      yield* runners.send(new Cheer({ id: event.rival }));
    });
  }),
);

/**
 * Runners who each finish by themselves: nothing one does reaches another.
 * What one runner does from start to end is all any of them does.
 */
export class Solo extends Domain.Model("Solo", {
  aggregates: [Runner],
  policies: [Pace],
  eventually: {
    NobodyIsLeftRunning: (race) => race.Runner.every((runner) => runner.state._tag !== "Running"),
  },
}) {}

export class SoloApi extends Domain.Api("SoloApi", {
  model: Solo,
  commands: ["Start"],
  views: [],
  streams: [],
  queries: [],
}) {}

/**
 * The same, where a runner that finishes has its rival cheered. The rule is
 * still true. One runner by itself no longer stands for all of them, so it is
 * checked as far as the search goes and no further.
 */
export class Relay extends Domain.Model("Relay", {
  aggregates: [Runner],
  policies: [Pace, Fans],
  eventually: {
    NobodyIsLeftRunning: (race) => race.Runner.every((runner) => runner.state._tag !== "Running"),
  },
}) {}

export class RelayApi extends Domain.Api("RelayApi", {
  model: Relay,
  commands: ["Start"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Whenever a runner finishes, its rival is tripped: if it was done, it is out again for good. */
export class Spite extends Domain.Policy("Spite", { from: Runner, on: [RunnerFinished] }) {}

export const SpiteLive = Spite.toLayer(
  Effect.gen(function* () {
    const runners = yield* Runner;
    return Effect.fn(function* ({ source, event }) {
      // Nobody trips themselves.
      if (event.rival !== source.id) yield* runners.send(new Trip({ id: event.rival }));
    });
  }),
);

/**
 * The same, where the rule is false, and only two runners show it: one
 * finishes, and the rival it names, done long since, is left running. One
 * runner by itself never trips anyone.
 */
export class Spiteful extends Domain.Model("Spiteful", {
  aggregates: [Runner],
  policies: [Pace, Spite],
  eventually: {
    NobodyIsLeftRunning: (race) => race.Runner.every((runner) => runner.state._tag !== "Running"),
  },
}) {}

export class SpitefulApi extends Domain.Api("SpitefulApi", {
  model: Spiteful,
  commands: ["Start"],
  views: [],
  streams: [],
  queries: [],
}) {}

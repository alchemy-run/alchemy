import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

export class DepotKnocked extends Domain.Event("DepotKnocked", { errand: Schema.String }) {}
export class DepotTook extends Domain.Event("DepotTook", {}) {}

export class IsShut extends Domain.Rejection("IsShut", {}) {}

/** Knock on a depot, on behalf of an errand. It shuts at the third knock. */
export class Knock extends Domain.Command("Knock", {
  input: { id: Schema.String, errand: Schema.String },
  events: [DepotKnocked],
}) {}

/** Take from a depot: one that has shut gives nothing. */
export class Take extends Domain.Command("Take", {
  input: { id: Schema.String },
  events: [DepotTook],
  rejects: [IsShut],
}) {}

/** A depot: open until it has been knocked on three times. */
export class Depot extends Domain.Aggregate("Depot", {
  id: Schema.String,
  state: Schema.Struct({ knocks: Schema.Number }),
  initial: { knocks: 0 },
  commands: [Knock, Take],
  keyOf: (cmd) => cmd.id,
  decide: {
    Knock: (_, command) => [new DepotKnocked({ errand: command.errand })],
    Take: (depot) => (depot.knocks >= 3 ? new IsShut() : [new DepotTook({})]),
  },
  evolve: {
    DepotKnocked: (depot) => ({ knocks: depot.knocks + 1 }),
    DepotTook: (depot) => depot,
  },
}) {}

export class ErrandAsked extends Domain.Event("ErrandAsked", { depot: Schema.String }) {}
export class ErrandDone extends Domain.Event("ErrandDone", {}) {}
export class ErrandGivenUp extends Domain.Event("ErrandGivenUp", {}) {}
export class ErrandAskedAgain extends Domain.Event("ErrandAskedAgain", {}) {}

export class AlreadyAsked extends Domain.Rejection("AlreadyAsked", {}) {}

export class Ask extends Domain.Command("Ask", {
  input: { id: Schema.String, depot: Schema.String },
  events: [ErrandAsked],
  rejects: [AlreadyAsked],
}) {}

export class Finish extends Domain.Command("Finish", {
  input: { id: Schema.String },
  events: [ErrandDone],
}) {}

export class GiveUp extends Domain.Command("GiveUp", {
  input: { id: Schema.String },
  events: [ErrandGivenUp],
}) {}

/** Put an errand that ended back to asked, with nothing to run it. */
export class AskAgain extends Domain.Command("AskAgain", {
  input: { id: Schema.String },
  events: [ErrandAskedAgain],
}) {}

/** An errand: asked of a depot, then done or given up. */
export class Errand extends Domain.Aggregate("Errand", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Asked", {}),
    Schema.TaggedStruct("Done", {}),
    Schema.TaggedStruct("GivenUp", {}),
  ]),
  initial: { _tag: "New" },
  commands: [Ask, Finish, GiveUp, AskAgain],
  keyOf: (cmd) => cmd.id,
  decide: {
    Ask: (errand, command) =>
      errand._tag === "New" ? [new ErrandAsked({ depot: command.depot })] : new AlreadyAsked(),
    Finish: (errand) => (errand._tag === "Asked" ? [new ErrandDone({})] : []),
    GiveUp: (errand) => (errand._tag === "Asked" ? [new ErrandGivenUp({})] : []),
    AskAgain: (errand) =>
      errand._tag === "Done" || errand._tag === "GivenUp" ? [new ErrandAskedAgain({})] : [],
  },
  evolve: {
    ErrandAsked: () => ({ _tag: "Asked" as const }),
    ErrandDone: () => ({ _tag: "Done" as const }),
    ErrandGivenUp: () => ({ _tag: "GivenUp" as const }),
    ErrandAskedAgain: () => ({ _tag: "Asked" as const }),
  },
}) {}

/** Runs an errand: takes from its depot, and records on the errand how that went. */
export class Run extends Domain.Saga("Run", {
  key: Schema.String,
  input: { errand: Schema.String, depot: Schema.String },
}) {}

export const RunLive = Run.toLayer(
  Effect.gen(function* () {
    const depots = yield* Depot;
    const errands = yield* Errand;
    return Effect.fn(function* ({ errand, depot }) {
      const took = yield* Activity.make({
        name: "take",
        success: Schema.Boolean,
        execute: depots.send(new Take({ id: depot })).pipe(
          Effect.map(() => true),
          Effect.catchTag("IsShut", () => Effect.succeed(false)),
        ),
      });
      yield* Activity.make({
        name: "record",
        execute: took
          ? errands.send(new Finish({ id: errand }))
          : errands.send(new GiveUp({ id: errand })),
      });
    });
  }),
);

/** The same, where an errand whose depot has shut is forgotten. */
export class CarelessRun extends Domain.Saga("CarelessRun", {
  key: Schema.String,
  input: { errand: Schema.String, depot: Schema.String },
}) {}

export const CarelessRunLive = CarelessRun.toLayer(
  Effect.gen(function* () {
    const depots = yield* Depot;
    const errands = yield* Errand;
    return Effect.fn(function* ({ errand, depot }) {
      const took = yield* Activity.make({
        name: "take",
        success: Schema.Boolean,
        execute: depots.send(new Take({ id: depot })).pipe(
          Effect.map(() => true),
          Effect.catchTag("IsShut", () => Effect.succeed(false)),
        ),
      });
      if (!took) return;
      yield* Activity.make({
        name: "record",
        execute: errands.send(new Finish({ id: errand })),
      });
    });
  }),
);

/** Whenever an errand is asked, it is run, under its own id. */
export class Runner extends Domain.Policy("Runner", { from: Errand, on: [ErrandAsked] }) {}

export const RunnerLive = Runner.toLayer(
  Effect.gen(function* () {
    const runs = yield* Run;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, { errand: source.id, depot: event.depot });
    });
  }),
);

/** The same, with the saga that forgets. */
export class CarelessRunner extends Domain.Policy("CarelessRunner", {
  from: Errand,
  on: [ErrandAsked],
}) {}

export const CarelessRunnerLive = CarelessRunner.toLayer(
  Effect.gen(function* () {
    const runs = yield* CarelessRun;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(source, { errand: source.id, depot: event.depot });
    });
  }),
);

/** The same, with one run for each depot: a second errand of a depot starts nothing. */
export class DepotRunner extends Domain.Policy("DepotRunner", {
  from: Errand,
  on: [ErrandAsked],
}) {}

export const DepotRunnerLive = DepotRunner.toLayer(
  Effect.gen(function* () {
    const runs = yield* Run;
    return Effect.fn(function* ({ source, event }) {
      yield* runs.start(event.depot, { errand: source.id, depot: event.depot });
    });
  }),
);

/** Whenever a depot is knocked on, the errand it was for is asked again: a depot's event, an errand's command. */
export class Echo extends Domain.Policy("Echo", { from: Depot, on: [DepotKnocked] }) {}

export const EchoLive = Echo.toLayer(
  Effect.gen(function* () {
    const errands = yield* Errand;
    return Effect.fn(function* ({ event }) {
      yield* errands.send(new AskAgain({ id: event.errand }));
    });
  }),
);

/**
 * Errands a saga runs to their end. No command keeps the rule by itself: an
 * errand is asked, and it is the saga that ends it. One errand among any
 * depots, followed to the end of what it does, shows every one ends.
 */
export class Errands extends Domain.Model("Errands", {
  aggregates: [Depot, Errand],
  policies: [Runner],
  sagas: [Run],
  invariants: {
    NoErrandIsLeftAsked: (town) => town.Errand.every((errand) => errand.state._tag !== "Asked"),
  },
  eventually: {
    EveryErrandEnds: (town) =>
      town.Errand.every(
        (errand) => errand.state._tag === "Done" || errand.state._tag === "GivenUp",
      ),
  },
}) {}

export class ErrandsApi extends Domain.Api("ErrandsApi", {
  model: Errands,
  commands: ["Ask", "Knock"],
  views: [],
  streams: [],
  queries: [],
}) {}

/**
 * The same, where the saga forgets an errand whose depot has shut. The rule
 * is false, and it takes three knocks and an errand to show it: more commands
 * than a short search sends. A depot in any state its rules allow is shut.
 */
export class Careless extends Domain.Model("Careless", {
  aggregates: [Depot, Errand],
  policies: [CarelessRunner],
  sagas: [CarelessRun],
  invariants: {
    NoErrandIsLeftAsked: (town) => town.Errand.every((errand) => errand.state._tag !== "Asked"),
  },
}) {}

export class CarelessApi extends Domain.Api("CarelessApi", {
  model: Careless,
  commands: ["Ask", "Knock"],
  views: [],
  streams: [],
  queries: [],
}) {}

/**
 * The same as `Errands`, where a knock asks its errand again. The rule is
 * false: an errand that ended is asked again, and nothing runs it. No errand
 * does that to itself: it is a depot's event that reaches it.
 */
export class Echoing extends Domain.Model("Echoing", {
  aggregates: [Depot, Errand],
  policies: [Runner, Echo],
  sagas: [Run],
  invariants: {
    NoErrandIsLeftAsked: (town) => town.Errand.every((errand) => errand.state._tag !== "Asked"),
  },
}) {}

export class EchoingApi extends Domain.Api("EchoingApi", {
  model: Echoing,
  commands: ["Ask", "Knock"],
  views: [],
  streams: [],
  queries: [],
}) {}

/**
 * The same as `Errands`, with one run for each depot. The rule is false, and
 * only two errands show it: the second of a depot starts no run. One errand
 * by itself always starts its own.
 */
export class Crowded extends Domain.Model("Crowded", {
  aggregates: [Depot, Errand],
  policies: [DepotRunner],
  sagas: [Run],
  invariants: {
    NoErrandIsLeftAsked: (town) => town.Errand.every((errand) => errand.state._tag !== "Asked"),
  },
}) {}

export class CrowdedApi extends Domain.Api("CrowdedApi", {
  model: Crowded,
  commands: ["Ask", "Knock"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class NoteLapsed extends Domain.Event("NoteLapsed", {}) {}
export class NoteRevived extends Domain.Event("NoteRevived", {}) {}
export class NoteWritten extends Domain.Event("NoteWritten", {}) {}

export class Write extends Domain.Command("Write", {
  input: { id: Schema.String },
  events: [NoteWritten],
  rejects: [AlreadyAsked],
}) {}

export class Lapse extends Domain.Command("Lapse", {
  input: { id: Schema.String },
  events: [NoteLapsed],
}) {}

export class Revive extends Domain.Command("Revive", {
  input: { id: Schema.String },
  events: [NoteRevived],
}) {}

/** A note: written, then lapsed, and kept only if it is revived after that. */
export class Note extends Domain.Aggregate("Note", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Written", {}),
    Schema.TaggedStruct("Lapsed", {}),
    Schema.TaggedStruct("Kept", {}),
  ]),
  initial: { _tag: "New" },
  commands: [Write, Lapse, Revive],
  keyOf: (cmd) => cmd.id,
  decide: {
    Write: (note) => (note._tag === "New" ? [new NoteWritten({})] : new AlreadyAsked()),
    Lapse: (note) => (note._tag === "Written" ? [new NoteLapsed({})] : []),
    Revive: (note) => (note._tag === "Lapsed" ? [new NoteRevived({})] : []),
  },
  evolve: {
    NoteWritten: () => ({ _tag: "Written" as const }),
    NoteLapsed: () => ({ _tag: "Lapsed" as const }),
    NoteRevived: () => ({ _tag: "Kept" as const }),
  },
}) {}

/** Whenever a note is written, it lapses in an hour and is revived in an hour: in either order. */
export class Timing extends Domain.Policy("Timing", { from: Note, on: [NoteWritten] }) {}

export const TimingLive = Timing.toLayer(
  Effect.gen(function* () {
    const notes = yield* Note;
    return Effect.fn(function* ({ source }) {
      yield* notes.schedule(new Lapse({ id: source.id }), { after: "1 hour" });
      yield* notes.schedule(new Revive({ id: source.id }), { after: "1 hour" });
    });
  }),
);

/**
 * Notes whose rule is false in one order of two schedules: revived first,
 * which does nothing to a note not yet lapsed, and then lapsed for good.
 */
export class Notes extends Domain.Model("Notes", {
  aggregates: [Note],
  policies: [Timing],
  eventually: {
    NoNoteStaysLapsed: (desk) => desk.Note.every((note) => note.state._tag !== "Lapsed"),
  },
}) {}

export class NotesApi extends Domain.Api("NotesApi", {
  model: Notes,
  commands: ["Write"],
  views: [],
  streams: [],
  queries: [],
}) {}

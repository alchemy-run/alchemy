import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class EntrantStarted extends Domain.Event("EntrantStarted", {}) {}
export class EntrantFinished extends Domain.Event("EntrantFinished", {}) {}
export class FinishNoted extends Domain.Event("FinishNoted", { by: Schema.String }) {}

export class Enter extends Domain.Command("Enter", {
  input: { id: Schema.String },
  events: [EntrantStarted],
}) {}

export class Cross extends Domain.Command("Cross", {
  input: { id: Schema.String },
  events: [EntrantFinished],
}) {}

export class Note extends Domain.Command("Note", {
  input: { id: Schema.String, by: Schema.String },
  events: [FinishNoted],
}) {}

/** The one instance every finish is noted on. */
export const JUDGE = "judge";

/**
 * An entrant in a race, and the judge of it: the same aggregate, and the
 * judge is the instance called `judge`. It notes who finished first, and
 * whether anyone else finished after.
 */
export class Entrant extends Domain.Aggregate("Entrant", {
  id: Schema.String,
  state: Schema.Struct({
    running: Schema.Boolean,
    first: Schema.NullOr(Schema.String),
    second: Schema.Boolean,
  }),
  initial: { running: false, first: null, second: false },
  commands: [Enter, Cross, Note],
  keyOf: (cmd) => cmd.id,
  decide: {
    Enter: (entrant) => (entrant.running ? [] : [new EntrantStarted({})]),
    Cross: (entrant) => (entrant.running ? [new EntrantFinished({})] : []),
    Note: (_, command) => [new FinishNoted({ by: command.by })],
  },
  evolve: {
    EntrantStarted: (entrant) => ({ ...entrant, running: true }),
    EntrantFinished: (entrant) => ({ ...entrant, running: false }),
    FinishNoted: (entrant, event) =>
      entrant.first === null
        ? { ...entrant, first: event.by }
        : entrant.first === event.by
          ? entrant
          : { ...entrant, second: true },
  },
}) {}

/** Whenever an entrant starts, it crosses the line in an hour. */
export class Clock extends Domain.Policy("Clock", { from: Entrant, on: [EntrantStarted] }) {}

export const ClockLive = Clock.toLayer(
  Effect.gen(function* () {
    const entrants = yield* Entrant;
    return Effect.fn(function* ({ source }) {
      yield* entrants.schedule(new Cross({ id: source.id }), { after: "1 hour" });
    });
  }),
);

/** Whenever an entrant finishes, the judge notes it: every entrant's event, one instance's command. */
export class Notes extends Domain.Policy("Notes", { from: Entrant, on: [EntrantFinished] }) {}

export const NotesLive = Notes.toLayer(
  Effect.gen(function* () {
    const entrants = yield* Entrant;
    return Effect.fn(function* ({ source }) {
      if (source.id !== JUDGE) yield* entrants.send(new Note({ id: JUDGE, by: source.id }));
    });
  }),
);

/**
 * A race the judge is meant to see one finisher of. One entrant by itself
 * never gives it a second: it takes two, each started by a caller, and
 * nothing either does reaches the other but through the judge.
 */
export class Race extends Domain.Model("Race", {
  aggregates: [Entrant],
  policies: [Clock, Notes],
  eventually: {
    NobodyFinishesSecond: (race) => race.Entrant.every((entrant) => !entrant.state.second),
  },
}) {}

export class RaceApi extends Domain.Api("RaceApi", {
  model: Race,
  commands: ["Enter"],
  views: [],
  streams: [],
  queries: [],
}) {}

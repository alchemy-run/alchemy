import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const NoteState = Schema.Struct({ text: Schema.String, edits: Schema.Int });

export class Written extends Domain.Event("Written", { text: Schema.String }) {}

/** A roll-up that carries the whole note. */
export class Carried extends Domain.Event("Carried", { state: NoteState }) {}

export class Write extends Domain.Command("Write", {
  input: { id: Schema.String, text: Schema.String },
  events: [Written],
}) {}

/** A note, written over and over. */
export class Note extends Domain.Aggregate("Note", {
  id: Schema.String,
  state: NoteState,
  initial: { text: "", edits: 0 },
  invariants: {
    EditsAreCounted: (note) => note.edits >= 0,
  },
  commands: [Write],
  events: [Carried],
  keyOf: (command) => command.id,
  decide: {
    Write: (_, { text }) => [new Written({ text })],
  },
  evolve: {
    Written: (note, { text }) => ({ text, edits: note.edits + 1 }),
    Carried: (_, { state }) => state,
  },
}) {}

/** Every note written, kept outside the model. */
export class Log extends Domain.Projection("Log", {
  from: [Note],
  key: Note,
  on: [Written],
}) {}

export const LogLive = Log.toLayer(
  Effect.succeed({ write: () => Effect.void, rewrite: () => Effect.void }),
);

/** Blanks what a note says, and nothing a rule speaks of. */
export class Redact extends Domain.Rewrite("Redact", {
  of: Note,
  events: {
    Written: () => new Written({ text: "" }),
    Carried: ({ state }) => new Carried({ state: { ...state, text: "" } }),
  },
}) {}

/** Carries the whole note forward. */
export class CarryForward extends Domain.Compaction("CarryForward", {
  of: Note,
  rollup: (note) => [new Carried({ state: note })],
}) {}

export const CarryForwardLive = CarryForward.toLayer(Effect.succeed(() => Effect.void));

/**
 * A journal: every note written reaches the log. Each kind of class the
 * prover reads from a file is here once: an aggregate, a projection a rule
 * reads, a rewrite and a compaction.
 */
export class Journal extends Domain.Model("Journal", {
  aggregates: [Note],
  projections: [Log],
  rewrites: [Redact],
  compactions: [CarryForward],
  invariants: {
    EveryNoteIsLogged: (journal) =>
      journal.Note.every(
        (note) => note.state.edits === 0 || journal.Log.some((entry) => entry.id === note.id),
      ),
  },
}) {}

export class JournalApi extends Domain.Api("JournalApi", {
  model: Journal,
  commands: ["Write"],
  views: [],
  streams: [],
  queries: [],
}) {}

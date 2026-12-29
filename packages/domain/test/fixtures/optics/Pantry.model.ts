import * as Domain from "@alchemy.run/domain";
import * as Optic from "effect/Optic";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

export const Jar = Schema.Struct({ name: Schema.String, grams: Schema.Int });
export type Jar = typeof Jar.Type;

export const PantryState = Schema.Struct({
  jars: Schema.Array(Jar),
  stock: Schema.Struct({ flour: Schema.Int, sugar: Schema.Int }),
  heaviest: Schema.Option(Schema.Int),
  note: Schema.optionalKey(Schema.String),
});
export type PantryState = typeof PantryState.Type;

const pantry = Optic.id<PantryState>();
const jars = pantry.key("jars");
// Every jar's weight, and the weight of each jar that is not empty.
const grams = jars.forEach((jar) => jar.key("grams"));
const filled = jars.forEach((jar) =>
  jar.key("grams").refine((weight): weight is number => weight > 0),
);
const flour = pantry.key("stock").at("flour");
const heaviest = pantry.key("heaviest").compose(Optic.some());
const note = pantry.optionalKey("note");

/** The first jar on the shelf, which an empty shelf has none of. */
const first = Optic.makeOptional<ReadonlyArray<Jar>, Jar>(
  (list) =>
    list.length > 0 ? Result.succeed(list[0]!) : Result.fail(new SchemaIssue.MissingKey(undefined)),
  (jar, list) =>
    list.length > 0
      ? Result.succeed([jar, ...list.slice(1)])
      : Result.fail(new SchemaIssue.MissingKey(undefined)),
);
const firstGrams = jars.compose(first).key("grams");

export class JarAdded extends Domain.Event("JarAdded", {
  name: Schema.String,
  grams: Schema.Int,
}) {}

export class Refilled extends Domain.Event("Refilled", { grams: Schema.Int }) {}

export class Scooped extends Domain.Event("Scooped", { grams: Schema.Int }) {}

export class Spilled extends Domain.Event("Spilled", { grams: Schema.Int }) {}

export class FlourUsed extends Domain.Event("FlourUsed", { grams: Schema.Int }) {}

export class Noted extends Domain.Event("Noted", { note: Schema.String }) {}

export class NoteCleared extends Domain.Event("NoteCleared", {}) {}

export class NotEnough extends Domain.Rejection("NotEnough", {}) {}

const weight = Schema.Int.check(Schema.isGreaterThan(0));

export class AddJar extends Domain.Command("AddJar", {
  input: { id: Schema.String, name: Schema.String, grams: weight },
  events: [JarAdded],
}) {}

export class Refill extends Domain.Command("Refill", {
  input: { id: Schema.String, grams: weight },
  events: [Refilled],
}) {}

export class Scoop extends Domain.Command("Scoop", {
  input: { id: Schema.String, grams: weight },
  events: [Scooped],
  rejects: [NotEnough],
}) {}

export class UseFlour extends Domain.Command("UseFlour", {
  input: { id: Schema.String, grams: weight },
  events: [FlourUsed],
  rejects: [NotEnough],
}) {}

export class Note extends Domain.Command("Note", {
  input: { id: Schema.String, note: Schema.optional(Schema.String) },
  events: [Noted, NoteCleared],
}) {}

export class Spill extends Domain.Command("Spill", {
  input: { id: Schema.String, grams: weight },
  events: [Spilled],
}) {}

/** Jars on a shelf and a stock of flour. Spill takes from every jar that is not empty. */
export class Pantry extends Domain.Aggregate("Pantry", {
  id: Schema.String,
  state: PantryState,
  initial: { jars: [], stock: { flour: 0, sugar: 0 }, heaviest: Option.none() },
  invariants: {
    NoJarBelowZero: (state) => Optic.getAll(state, grams).every((each) => each >= 0),
    FlourNeverNegative: (state) => Result.getOrElse(flour.getResult(state), () => 0) >= 0,
    HeaviestIsAWeight: (state) =>
      Result.match(heaviest.getResult(state), {
        onFailure: () => true,
        onSuccess: (most) => most > 0,
      }),
  },
  commands: [AddJar, Refill, Scoop, UseFlour, Note, Spill],
  keyOf: (cmd) => cmd.id,
  decide: {
    AddJar: (_, cmd) => [new JarAdded({ name: cmd.name, grams: cmd.grams })],
    Refill: (_, cmd) => [new Refilled({ grams: cmd.grams })],
    Scoop: (state, cmd) =>
      Result.match(firstGrams.getResult(state), {
        onFailure: () => new NotEnough({}),
        onSuccess: (held) =>
          held < cmd.grams ? new NotEnough({}) : [new Scooped({ grams: cmd.grams })],
      }),
    UseFlour: (state, cmd) =>
      Result.getOrElse(flour.getResult(state), () => 0) < cmd.grams
        ? new NotEnough({})
        : [new FlourUsed({ grams: cmd.grams })],
    Note: (_, cmd) =>
      cmd.note === undefined ? [new NoteCleared({})] : [new Noted({ note: cmd.note })],
    // Takes from every jar that holds anything, however little it holds.
    Spill: (state, cmd) =>
      Optic.getAll(state, filled).length > 0 ? [new Spilled({ grams: cmd.grams })] : [],
  },
  evolve: {
    JarAdded: (state, event) => {
      const added = jars.modify((list) => [...list, { name: event.name, grams: event.grams }])(
        state,
      );
      return Option.isSome(state.heaviest)
        ? heaviest.modify((most) => Math.max(most, event.grams))(added)
        : pantry.key("heaviest").replace(Option.some(event.grams), added);
    },
    Refilled: (state, event) => grams.modifyAll((each) => each + event.grams)(state),
    Scooped: (state, event) => firstGrams.modify((held) => held - event.grams)(state),
    FlourUsed: (state, event) => Optic.modify(state, flour, (held) => held - event.grams),
    Noted: (state, event) => note.replace(event.note, state),
    NoteCleared: (state) => note.replace(undefined, state),
    Spilled: (state, event) => Optic.modifyAll(state, filled, (each) => each - event.grams),
  },
}) {}

export class Pantrys extends Domain.Model("Pantrys", { aggregates: [Pantry] }) {}

export class PantrysApi extends Domain.Api("PantrysApi", {
  model: Pantrys,
  commands: ["AddJar", "Refill", "Scoop", "UseFlour", "Note", "Spill"],
  views: [],
  streams: [],
  queries: [],
}) {}

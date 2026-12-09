// A command catalog app: the app's logic is one closed record of commands.
// Each command has an argument codec, a result codec, a read or write mark,
// and a rule that is an Effect over the `Db` service. Nothing here knows a
// host: the same catalog can run on Convex, or on a SQL store in a Worker.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const Note = Schema.Struct({ channel: Schema.String, body: Schema.String });
export type Note = typeof Note.Type;

/** The tables as data: a host makes its own schema from them. */
export const tables = {
  notes: { schema: Note, indexes: { by_channel: ["channel"] } },
} as const;

/** What a rule may do with the store, in one all-or-nothing step. */
export interface DbShape {
  readonly insert: (table: "notes", note: Note) => Effect.Effect<string>;
  readonly byChannel: (channel: string) => Effect.Effect<ReadonlyArray<Note>>;
}

export class Db extends Context.Service<Db, DbShape>()("CommandCatalog/Db") {}

/** A command as a host runs it: encoded arguments in, encoded result out. */
export interface Command {
  readonly args: Schema.Top;
  readonly result: Schema.Top;
  /** The step writes nothing, so a host may run it as a query. */
  readonly readOnly: boolean;
  readonly run: (input: unknown) => Effect.Effect<unknown, never, Db>;
}

const command = <
  A extends Schema.Codec<any, any, never, never>,
  R extends Schema.Codec<any, any, never, never>,
>(definition: {
  readonly args: A;
  readonly result: R;
  readonly readOnly: boolean;
  readonly rule: (args: A["Type"]) => Effect.Effect<R["Type"], never, Db>;
}): Command => ({
  args: definition.args,
  result: definition.result,
  readOnly: definition.readOnly,
  // Bad arguments are a defect of the caller.
  run: (input) =>
    Schema.decodeUnknownEffect(definition.args)(input).pipe(
      Effect.flatMap(definition.rule),
      Effect.flatMap(Schema.encodeEffect(definition.result)),
      Effect.orDie,
    ),
});

export const commands = {
  "notes.add": command({
    args: Note,
    result: Schema.String,
    readOnly: false,
    rule: (note) => Db.use((db) => db.insert("notes", note)),
  }),
  "notes.list": command({
    args: Schema.Struct({ channel: Schema.String }),
    result: Schema.Array(Note),
    readOnly: true,
    rule: ({ channel }) => Db.use((db) => db.byChannel(channel)),
  }),
  "stats.count": command({
    args: Schema.Struct({ channel: Schema.String }),
    result: Schema.Number,
    readOnly: true,
    rule: ({ channel }) =>
      Effect.map(
        Db.use((db) => db.byChannel(channel)),
        (notes) => notes.length,
      ),
  }),
} satisfies Record<string, Command>;

export type CommandName = keyof typeof commands;

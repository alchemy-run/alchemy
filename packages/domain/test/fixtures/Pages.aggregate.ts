import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export class Editor extends Domain.RequestContext<Editor>()(
  "Pages/Editor",
  Schema.Struct({ id: Schema.String }),
) {}

/** Says who revises a page. */
export class EditorSession extends RpcMiddleware.Service<EditorSession, { provides: Editor }>()(
  "Pages/EditorSession",
) {}

export class Created extends Domain.Event("Created", {}) {}

export class Revised extends Domain.Event("Revised", { by: Schema.String }) {}

/** Sent by an import, which has no session. */
export class Create extends Domain.Command("Create", {
  input: { id: Schema.String },
  events: [Created],
}) {}

export class Revise extends Domain.Command("Revise", {
  middleware: [EditorSession],
  input: { id: Schema.String },
  events: [Revised],
}) {}

/**
 * A page only some commands have an editor for. `Revise` reads the editor in
 * `decide`, and the transition reads it as an option, since `Create` has none.
 */
export class Pages extends Domain.Aggregate("Pages", {
  id: Schema.String,
  state: Schema.Struct({ revisions: Schema.Int, by: Schema.String }),
  initial: { revisions: 0, by: "" },
  transitions: {
    ARevisionNamesItsEditor: Effect.fn(function* ({ before, after }) {
      if (after.revisions === before.revisions) return true;
      const editor = yield* Effect.serviceOption(Editor);
      return Option.isSome(editor) && editor.value.id === after.by;
    }),
  },
  commands: [Create, Revise],
  keyOf: (command) => command.id,
  decide: {
    Create: () => [new Created({})],
    Revise: Effect.fn(function* () {
      return [new Revised({ by: (yield* Editor).id })];
    }),
  },
  evolve: {
    Created: (page) => page,
    Revised: (page, event) => ({ revisions: page.revisions + 1, by: event.by }),
  },
}) {}

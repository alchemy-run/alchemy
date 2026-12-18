// The table and the declarations of a component that the app defines: an
// audit log. A path names the module and the function. It does not hold the
// name that the app mounts the component under.
import * as Convex from "@alchemy.run/convex/Server";
import * as Schema from "effect/Schema";

export const Entries = Convex.Table(
  "entries",
  Schema.Struct({
    action: Schema.String,
    detail: Schema.String,
    at: Schema.DateFromMillis,
  }),
  (table) => table.index("by_action", ["action"]),
);

export class EmptyAction extends Schema.TaggedError<EmptyAction>()("EmptyAction", {
  detail: Schema.String,
}) {}

export class Append extends Convex.Mutation<Append>()("log:append", {
  args: Schema.Struct({ action: Schema.String, detail: Schema.String }),
  returns: Entries.Id,
  error: EmptyAction,
}) {}

export class Latest extends Convex.Query<Latest>()("log:latest", {
  args: Schema.Struct({ limit: Schema.Number }),
  returns: Schema.Array(Entries.Document),
}) {}

/** A job of the component runs it. The app cannot call it. */
export class Mark extends Convex.Mutation<Mark>()("log:mark", {
  args: Schema.Struct({ detail: Schema.String }),
  internal: true,
}) {}

/** What a function of a component reads from a variable of the deployment. */
export class Variable extends Convex.Query<Variable>()("log:variable", {
  args: Schema.Struct({ name: Schema.String }),
  returns: Schema.NullOr(Schema.String),
}) {}

/** What a function of a component knows about the caller of the app's function. */
export class Caller extends Convex.Query<Caller>()("log:caller", {
  args: Schema.Struct({}),
  returns: Schema.NullOr(Schema.String),
}) {}

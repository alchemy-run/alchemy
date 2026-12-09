// The table and the declarations. No handler code: a frontend can import this file.
import * as Convex from "@alchemy.run/convex/Server";
import * as Schema from "effect/Schema";

export const Messages = Convex.Table(
  "messages",
  Schema.Struct({
    channel: Schema.String,
    body: Schema.String,
  }),
  (table) => table.index("by_channel", ["channel"]),
);

export class AddMessage extends Convex.Mutation<AddMessage>()("messages:add", {
  args: Schema.Struct({ channel: Schema.String, body: Schema.String }),
  returns: Messages.Id,
}) {}

export class ListMessages extends Convex.Query<ListMessages>()("messages:list", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.Array(Messages.Document),
}) {}

// `schema.ts` of the app. It is here, so the schema bundle holds no handler code.
export class AppSchema extends Convex.SchemaModule<AppSchema>()({
  main: import.meta.url,
  tables: [Messages],
}) {}

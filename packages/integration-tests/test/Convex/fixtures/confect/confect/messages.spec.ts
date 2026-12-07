import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import messagesTable from "./_generated/tables/messages";

export class EmptyChannel extends Schema.TaggedError<EmptyChannel>()("EmptyChannel", {}) {}

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      args: () => ({ channel: Schema.String }),
      returns: () => Schema.Array(messagesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "add",
      args: () => ({ channel: Schema.String, body: Schema.String }),
      returns: () => Id("messages"),
      error: () => EmptyChannel,
    }),
  );

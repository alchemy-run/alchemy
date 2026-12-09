import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import messagesTable from "./_generated/tables/messages";

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      returns: () => Schema.Array(messagesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "add",
      args: () => ({ body: Schema.String }),
      returns: () => Id("messages"),
    }),
  );

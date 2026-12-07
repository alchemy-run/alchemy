import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";

export default GroupSpec.makeNode().addFunction(
  FunctionSpec.publicNodeAction({
    name: "publish",
    args: () => ({ body: Schema.String }),
    returns: () => Schema.String,
  }),
);

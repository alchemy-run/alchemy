import * as Convex from "@alchemy.run/convex";
import * as Schema from "effect/Schema";

// The handler is in print.node.ts.
export class Print extends Convex.Action<Print>()("print:edition", {
  runtime: "node",
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

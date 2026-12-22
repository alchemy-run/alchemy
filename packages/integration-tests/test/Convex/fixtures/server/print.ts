import * as Convex from "@alchemy.run/convex";
import * as Schema from "effect/Schema";

export class Print extends Convex.Action<Print>()("print:edition", {
  returns: Schema.String,
}) {}

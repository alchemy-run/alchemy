import * as Convex from "@alchemy.run/convex";
import * as Schema from "effect/Schema";

export class Hash extends Convex.Action<Hash>()("hash:sha256", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.Struct({ digest: Schema.String, runtime: Schema.String }),
  error: Schema.String,
}) {}

/** Shares the prefix `hash:`, so it must run in the same runtime as `Hash`. */
export class Name extends Convex.Action<Name>()("hash:name", { returns: Schema.String }) {}

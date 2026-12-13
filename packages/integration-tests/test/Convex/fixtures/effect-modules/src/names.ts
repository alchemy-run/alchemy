// A Node.js action that uses a package from npm. With the package in
// `node.externalPackages` the bundle leaves it out, and Convex installs it.
import * as Convex from "@alchemy.run/convex/Server";
import toCamelCase from "camelcase";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class CamelCase extends Convex.Action<CamelCase>()("names:camelCase", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

export const camelCase = Convex.serve(
  CamelCase,
  Layer.succeed(
    CamelCase,
    Effect.fn(function* ({ text }) {
      return toCamelCase(text);
    }),
  ),
  { main: import.meta.url, runtime: "node" },
);

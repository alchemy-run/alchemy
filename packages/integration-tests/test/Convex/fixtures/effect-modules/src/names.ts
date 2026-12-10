// A Node.js action that uses a package from npm. With the package in
// `node.externalPackages` the bundle leaves it out, and Convex installs it.
import * as Convex from "@alchemy.run/convex/Server";
import camelCase from "camelcase";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class CamelCase extends Convex.Action<CamelCase>()("names:camelCase", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

export class NamesModule extends Convex.Module<NamesModule>()(
  { main: import.meta.url, functions: [CamelCase], runtime: "node" },
  Layer.succeed(
    CamelCase,
    Effect.fn(function* ({ text }) {
      return camelCase(text);
    }),
  ),
) {}

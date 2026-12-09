// A Node.js module and the schema class in one file. A deploy refuses it:
// the schema is evaluated in the default runtime, and its bundle would hold
// this whole file.
import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Messages } from "../messages.ts";

export class Hash extends Convex.Action<Hash>()("node_side:hash", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

export class NodeSide extends Convex.Module<NodeSide>()(
  "node_side",
  { main: import.meta.url, functions: [Hash], runtime: "node" },
  Layer.succeed(
    Hash,
    Effect.fn(function* ({ text }) {
      return createHash("sha256").update(text).digest("hex");
    }),
  ),
) {}

export class SchemaInNodeFile extends Convex.SchemaModule<SchemaInNodeFile>()({
  main: import.meta.url,
  tables: [Messages],
}) {}

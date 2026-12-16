// A Node.js module and the HTTP class in one file. A deploy refuses it: the
// routes run in the default runtime, and their bundle would hold this whole
// file.
import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Hash extends Convex.Action<Hash>()("node_side:hash", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

export class NodeSide extends Convex.Module<NodeSide>()(
  { main: import.meta.url, functions: [Hash], runtime: "node" },
  Layer.succeed(
    Hash,
    Effect.fn(function* ({ text }) {
      return createHash("sha256").update(text).digest("hex");
    }),
  ),
) {}

export class HttpInNodeFile extends Convex.HttpModule<HttpInNodeFile>()(
  { main: import.meta.url },
  HttpRouter.add("GET", "/health", HttpServerResponse.text("ok")),
) {}

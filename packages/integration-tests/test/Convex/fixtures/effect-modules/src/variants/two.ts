// Two modules in one file: one of the default runtime, one of Node.js.
import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Echo extends Convex.Query<Echo>()("two_default:echo", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

const EchoLive = Layer.succeed(
  Echo,
  Effect.fn(function* ({ text }) {
    return text;
  }),
);

export const twoDefault = Convex.serve(Echo, EchoLive, { main: import.meta.url });

export class Hash extends Convex.Action<Hash>()("two_node:hash", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

const HashLive = Layer.succeed(
  Hash,
  Effect.fn(function* ({ text }) {
    return createHash("sha256").update(text).digest("hex");
  }),
);

export const twoNode = Convex.serve(Hash, HashLive, { main: import.meta.url, runtime: "node" });

// One file with everything of a module: the declaration, the Layer and the
// class. It imports `node:crypto`, so the module runs in Node.js.
import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ListMessages } from "./messages.ts";

export class Sha256 extends Convex.Action<Sha256>()("digest:sha256", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.String,
}) {}

export const DigestLive = Layer.succeed(
  Sha256,
  Effect.fn(function* ({ channel }) {
    const messages = yield* Convex.run(ListMessages, { channel });
    const bodies = messages.map((message) => message.body).join("\n");
    return createHash("sha256").update(bodies).digest("hex");
  }),
);

export class DigestModule extends Convex.Module<DigestModule>()(
  "digest",
  { main: import.meta.url, functions: [Sha256], runtime: "node" },
  DigestLive,
) {}

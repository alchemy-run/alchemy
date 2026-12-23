import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Random extends Convex.Action<Random>()("random:hash", { returns: Schema.String }) {}
const RandomLive = Layer.succeed(Random, {
  main: import.meta.url,
  runtime: "node",
  handler: () => Effect.sync(() => createHash("sha256").digest("hex")),
});

// An HTTP action always runs in the default runtime, so its bundle needs this file.
class Health extends Convex.HttpAction<Health>()({
  method: "GET",
  path: "/health",
  success: Schema.String,
}) {}
const HealthLive = Layer.succeed(Health, () => Effect.succeed("ok"));

export const OneFile = Convex.Server("OneFile", { functions: [Random], http: [Health] });
export default OneFile.make({ main: import.meta.url }, Layer.mergeAll(RandomLive, HealthLive));

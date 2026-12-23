import * as Convex from "@alchemy.run/convex";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Health extends Convex.HttpAction<Health>()({
  method: "GET",
  path: "/health",
  success: Schema.String,
}) {}
export const HealthLive = Layer.effect(
  Health,
  Effect.gen(function* () {
    const status = yield* Config.String("SERVER_HEALTH");
    return () => Effect.succeed(status);
  }),
);
class Version extends Convex.HttpAction<Version>()({
  method: "GET",
  path: "/app-version",
  success: Schema.Number,
}) {}
const VersionLive = Layer.succeed(Version, () => Effect.succeed(1));
class Echo extends Convex.HttpAction<Echo>()({
  method: "POST",
  path: "/health",
  query: { times: Schema.optional(Schema.FiniteFromString) },
  headers: { "x-key": Schema.Literal("hidden") },
  payload: Schema.Struct({ message: Schema.NonEmptyString }),
  success: Schema.String,
}) {}
const EchoLive = Layer.succeed(Echo, ({ payload }) => Effect.succeed(payload.message));

export const HttpOnly = Convex.Server("HttpOnly", { functions: [], http: [Health, Version, Echo] });
export default HttpOnly.make(
  { main: import.meta.url },
  Layer.mergeAll(HealthLive, VersionLive, EchoLive),
);

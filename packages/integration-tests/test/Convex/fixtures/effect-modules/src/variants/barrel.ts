// A module file that imports the package root, which also holds the
// deploy-time code, where the other files import `@alchemy.run/convex/Server`.
import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Ping extends Convex.Query<Ping>()("barrel:ping", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

const BarrelLive = Layer.succeed(
  Ping,
  Effect.fn(function* () {
    return "pong";
  }),
);

export class BarrelModule extends Convex.Module<BarrelModule>()(
  "barrel",
  { main: import.meta.url, functions: [Ping] },
  BarrelLive,
) {}

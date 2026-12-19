import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Headline } from "./headlines.ts";

// Both components use the same path. A component can reach only its own handlers.
export class Stamp extends Convex.Query<Stamp>()("entries:copy", {
  args: Headline,
  returns: Schema.String,
}) {}
export const Vault = Convex.Component("vault", { functions: [Stamp] });
const StampLive = Layer.effect(
  Stamp,
  Effect.gen(function* () {
    const suffix = yield* Config.String("VAULT_SUFFIX");
    return Effect.fn(function* ({ headline }) {
      const title = yield* Config.String("PRESS_TITLE").pipe(
        Config.withDefault("private"),
        Effect.orDie,
      );
      return !Reflect.has(globalThis, "__pressLoaded") && title === "private"
        ? headline + suffix
        : "leaked";
    });
  }),
);
export default Vault.make({ main: import.meta.url }, StampLive);

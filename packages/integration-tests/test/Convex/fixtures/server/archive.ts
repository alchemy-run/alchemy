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
const Vault = Convex.Component("vault", { functions: [Stamp] });
const StampLive = Layer.effect(
  Stamp,
  Effect.gen(function* () {
    const suffix = yield* Config.String("VAULT_SUFFIX");
    return Effect.fn(function* ({ headline }) {
      const title = yield* Config.String("PRESS_TITLE").pipe(
        Config.withDefault("private"),
        Effect.orDie,
      );
      return title === "private" ? headline + suffix : "leaked";
    });
  }),
);
export const VaultLive = Vault.make().pipe(Layer.provide(StampLive), Vault.register);

export class Copy extends Convex.Query<Copy>()("entries:copy", {
  args: Headline,
  returns: Schema.String,
}) {}
export const Archive = Convex.Component("archive", { functions: [Copy], components: [Vault] });
const CopyLive = Layer.succeed(Copy, (entry) => Vault.run(Stamp, entry));
export const ArchiveLive = Archive.make().pipe(
  Layer.provide(CopyLive),
  Archive.register,
  Layer.provide(VaultLive),
);

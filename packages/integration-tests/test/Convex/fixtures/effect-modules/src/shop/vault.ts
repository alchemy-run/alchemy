// A component inside the shop component. Its Layer reads a variable.
import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Seal extends Convex.Query<Seal>()("seals:seal", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

const SealLive = Layer.effect(
  Seal,
  Effect.gen(function* () {
    const mark = yield* Config.String("VAULT_MARK");
    return Effect.fn(function* ({ text }) {
      return yield* Effect.succeed(`${mark}${text}`);
    });
  }),
);

export const seal = Convex.serve(Seal, SealLive, { main: import.meta.url });

export const Vault = Convex.Component("vault", { functions: [seal] });

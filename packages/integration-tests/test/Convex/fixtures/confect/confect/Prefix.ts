import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Prefixes each message. Its value is a deployment variable. */
export class Prefix extends Context.Service<Prefix, { readonly value: string }>()(
  "fixture/Prefix",
) {}

// Convex.Functions reads MESSAGE_PREFIX on the deploying machine when it
// builds this layer, and sets it on the deployment.
export const PrefixLive = Layer.effect(
  Prefix,
  Effect.gen(function* () {
    return { value: yield* Config.String("MESSAGE_PREFIX") };
  }),
).pipe(Layer.orDie);

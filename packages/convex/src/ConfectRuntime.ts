import type { ProviderCollectionLike } from "alchemy/Provider";
import { type BaseRuntimeContext, RuntimeContext, unpackEnvValue } from "alchemy/RuntimeContext";
import type { Stack } from "alchemy/Stack";
import { StackContext } from "alchemy/StackContext";
import { Stage } from "alchemy/Stage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/**
 * What Alchemy bindings read in a Convex function: the variables
 * `Convex.Functions` set on the deployment when it ran the dependency layers
 * at deploy.
 */
const runtimeContext: BaseRuntimeContext = {
  Type: "Convex.Functions",
  id: "Convex.Functions",
  env: {},
  get: <T>(key: string) =>
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the raw value: Config would unwrap what unpackEnvValue decodes
    Effect.sync(() => unpackEnvValue<T>(process.env[key])),
  // `yield* output` sets, then gets. The value was set at deploy, so setting
  // here only names the key.
  set: (key) => Effect.succeed(key),
};

/** The services a binding's constructor needs, beyond its own Layers. */
export type ConfectRuntimeServices = RuntimeContext | Stack | Stage | ProviderCollectionLike;

/**
 * Lets the dependency layers of a Confect app use Alchemy bindings, such as an
 * action that sends to an SQS queue.
 *
 * At deploy, `Convex.Functions` builds the app's dependency layers to find
 * what they bind, and creates it: an IAM user for the queue, say. It sets the
 * variables each binding reads on the deployment. In a Convex function, this
 * Layer reads them back.
 *
 * Provide it to the layers that bind, from a root dependencies file for
 * actions only: queries and mutations can't call other services.
 *
 * ### Binding Resources in Actions
 * **Example:** `confect/dependencies.nodeAction.ts`
 * ```typescript
 * import { ConfectRuntime } from "@alchemy.run/convex/ConfectRuntime";
 * import * as Layer from "effect/Layer";
 * import { OutboxLive } from "./Outbox.ts";
 *
 * export default OutboxLive.pipe(Layer.provideMerge(ConfectRuntime));
 * ```
 *
 * @primitive
 * @product Functions
 */
export const ConfectRuntime: Layer.Layer<ConfectRuntimeServices> = Layer.effectContext(
  Effect.gen(function* () {
    // At deploy, `Convex.Functions` provides a runtime context that records
    // the bindings, and the stack itself: pass them through.
    const deploying = yield* Effect.serviceOption(RuntimeContext);
    if (Option.isSome(deploying)) {
      return (yield* Effect.context<never>()) as Context.Context<ConfectRuntimeServices>;
    }
    // Bindings check this to skip their deploy-time wiring.
    globalThis.__ALCHEMY_RUNTIME__ = true;
    // Unset when nothing bound at deploy: no resource is read then.
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- set by Convex.Functions; read by name, as Convex requires
    const name = process.env.ALCHEMY_STACK_NAME ?? "";
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- as above
    const stage = process.env.ALCHEMY_STAGE ?? "";
    // A declaration never calls its provider at runtime: the providers are
    // only in the type.
    return Context.make(RuntimeContext, runtimeContext).pipe(
      Context.add(StackContext, { name, stage, bindings: {}, resources: {}, actions: {} }),
      Context.add(Stage, stage),
    ) as Context.Context<ConfectRuntimeServices>;
  }),
);

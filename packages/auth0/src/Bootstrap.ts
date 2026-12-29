/**
 * Bootstrap for an effectful `Auth0.Action`. The generated entry imports
 * this module and the user's `main`, and exports the trigger's handler this
 * returns (`exports.onExecuteCredentialsExchange = bootstrap(main, …)`) —
 * see `alchemy/Runtime/Bootstrap` for why the entry is a shim.
 *
 * Auth0 runs an Action per request and hands its secrets to every call as
 * `event.secrets`, never as environment variables. The program is built
 * once per instance, on the first call, over a `ConfigProvider` reading
 * those secrets; each call then runs its handler in a fresh `Scope`, closed
 * before the call returns.
 */
import { runtimeConfigProvider } from "alchemy/Runtime";
import { entrypointLayer, entrypointTag, stackFromEnv } from "alchemy/Runtime/Bootstrap";
import { RuntimeContext, type BaseRuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import { layerWebCrypto as secureRandomLayer } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { layer as fetchHttpClientLayer } from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { ActionSecrets } from "./internal/ActionSecrets.ts";

// The program's handlers, read untyped: what they require is provided below
// (the instance's services, the call's `Scope` and the runtime context).
type Handler = (event: unknown, api: unknown) => Effect.Effect<unknown, unknown>;

interface Instance {
  readonly handlers: Record<string, Handler | undefined>;
  readonly services: Context.Context<never>;
  readonly runtimeContext: BaseRuntimeContext;
}

const start = (entrypoint: unknown, secrets: Record<string, string>): Promise<Instance> => {
  // Lives as long as the instance: Auth0 offers no shutdown hook, so
  // init-level finalizers never run (like workerd).
  const instanceScope = Scope.makeUnsafe();
  const entryLayer = entrypointLayer(entrypoint).pipe(
    Layer.provideMerge(stackFromEnv),
    Layer.provideMerge(Layer.mergeAll(fetchHttpClientLayer, secureRandomLayer)),
    Layer.provideMerge(
      ConfigProvider.layer(
        Effect.sync(() =>
          runtimeConfigProvider(
            ConfigProvider.fromEnv({ env: secrets, preserveEmptyStrings: true }),
          ),
        ),
      ),
    ),
    Layer.provideMerge(Layer.succeed(ActionSecrets, secrets)),
  );
  return Effect.runPromise(
    entryLayer.pipe(
      Layer.buildWithScope(instanceScope),
      Effect.flatMap((context) =>
        entrypointTag.pipe(
          Effect.map((action): Instance => ({
            // The handlers the program returned (`ActionRuntimeContext.shape`).
            handlers: (action.RuntimeContext.shape?.() ?? {}) as Instance["handlers"],
            // A Layer a handler provides builds per call.
            services: Context.omit(Layer.CurrentMemoMap)(context) as Context.Context<never>,
            runtimeContext: action.RuntimeContext as BaseRuntimeContext,
          })),
          Effect.provideContext(context),
        ),
      ),
      Scope.provide(instanceScope),
    ),
  );
};

/**
 * The Action's handler for `handlerName` (`onExecuteCredentialsExchange`):
 * builds the program on the first call, then runs the handler the program
 * returned under that name, in a fresh `Scope` per call. A failed handler
 * throws, which fails the Auth0 flow.
 */
export const bootstrap = (entrypoint: unknown, handlerName: string) => {
  let instance: Promise<Instance> | undefined;
  return async (event: { secrets?: Record<string, string> }, api: unknown): Promise<unknown> => {
    instance ??= start(entrypoint, { ...event.secrets }).catch((error: unknown) => {
      // Build again on the next call rather than failing every call.
      instance = undefined;
      throw error;
    });
    const { handlers, services, runtimeContext } = await instance;
    const handler = handlers[handlerName];
    if (typeof handler !== "function") {
      throw new Error(`The Action's program returns no ${handlerName} handler.`);
    }
    const scope = Scope.makeUnsafe();
    const exit = await Effect.suspend(() => handler(event, api)).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(RuntimeContext, runtimeContext),
      Effect.provideContext(services),
      Effect.runPromiseExit,
    );
    await Effect.runPromise(Scope.close(scope, exit));
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    return exit.value;
  };
};

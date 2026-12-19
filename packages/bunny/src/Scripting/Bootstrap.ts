/**
 * Bootstrap for the Effect form of `Bunny.Scripting.EdgeScript`. The
 * generated entry imports this module and the user's `main`, nothing else
 * (see `alchemy/Runtime/Bootstrap` for why the entry is a shim).
 */
import { RuntimeConfigProviderLive } from "alchemy/Runtime";
import { entrypointLayer, entrypointTag, stackConstant } from "alchemy/Runtime/Bootstrap";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import type { EdgeScriptFetch } from "./EdgeScriptRuntimeContext.ts";

/** The global an Edge Script registers its handler with. */
declare const Bunny: {
  readonly v1: {
    serve(handler: (request: Request) => Response | Promise<Response>): unknown;
  };
};

/**
 * Register the script's handler with bunny.net, and build the program the
 * first time a request arrives.
 *
 * The handler is registered while the module loads, as the platform
 * requires, and Construction (the layers, the bindings) runs once per
 * isolate on its first request, inside that request, so it never counts
 * against the 500 ms a script has to start. The build lives in a scope of
 * its own that is never closed: bunny.net gives a script no shutdown hook.
 * Each request still gets a fresh `Scope` from the handler.
 */
export const bootstrap = (
  entrypoint: unknown,
  stack: { readonly name: string; readonly stage: string },
): void => {
  const instanceScope = Scope.makeUnsafe();

  const entryLayer = entrypointLayer(entrypoint).pipe(
    Layer.provideMerge(stackConstant(stack.name, stack.stage)),
    Layer.provideMerge(
      Layer.mergeAll(
        FetchHttpClient.layer,
        SecureRandom.layerWebCrypto,
        Logger.layer([Logger.consolePretty()]),
      ),
    ),
    // Variables and secrets are the script's environment (`process.env`).
    Layer.provideMerge(RuntimeConfigProviderLive),
  );

  // `entrypointTag` is untyped (the entry is any platform), as in the Lambda bootstrap.
  const build: Effect.Effect<unknown, unknown> = Layer.buildWithScope(
    entryLayer,
    instanceScope,
  ).pipe(
    Effect.flatMap((context) =>
      entrypointTag.pipe(
        Effect.flatMap((script) => script.RuntimeContext.exports),
        Effect.map((exports: any) => exports.fetch),
        Effect.provideContext(context),
      ),
    ),
    Scope.provide(instanceScope),
  );

  let ready: Promise<unknown> | undefined;

  Bunny.v1.serve(async (request) => {
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the entrypoint is any platform program: `entrypointTag` is untyped in core
    ready ??= Effect.runPromise(build);
    const fetch = (await ready.catch((error: unknown) => {
      // A failed build is retried by the next request.
      ready = undefined;
      console.error("[alchemy] Edge Script failed to start", error);
      return undefined;
    })) as EdgeScriptFetch | undefined;
    return fetch === undefined ? new Response(null, { status: 500 }) : fetch(request);
  });
};

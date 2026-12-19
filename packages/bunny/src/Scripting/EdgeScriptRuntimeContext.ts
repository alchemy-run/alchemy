import { safeHttpEffect, type HttpEffect } from "alchemy/HttpEffect";
import * as Output from "alchemy/Output";
import {
  packEnvValueKeepRedacted,
  readEnvValue,
  type BaseRuntimeContext,
} from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as EffectHttp from "effect/http/HttpEffect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import type * as Scope from "effect/Scope";

/** The handler a running Edge Script answers requests with. */
export type EdgeScriptFetch = (request: Request) => Promise<Response>;

/**
 * The runtime context of an Effect-form `Bunny.Scripting.EdgeScript`.
 *
 * A script's bindings are its environment: `set` records a value at deploy,
 * which reconcile writes as an edge script variable or, for a `Redacted`
 * value, an edge script secret; `get` reads it back in the running script,
 * typed and `Redacted` as it was bound.
 *
 * bunny.net issues a script no identity token, so there is no `oidcToken`
 * here: a binding that needs a credential binds a key as a secret.
 */
export interface EdgeScriptRuntimeContext extends BaseRuntimeContext {
  serve<Req = never>(
    handler: HttpEffect<Req> | Effect.Effect<HttpEffect<Req>>,
    options?: { shape?: Record<string, unknown> },
  ): Effect.Effect<void, never, Req>;
  /** `fetch` is set in a running script once Construction returned a handler. */
  exports: Effect.Effect<{ fetch?: EdgeScriptFetch }>;
}

export const makeEdgeScriptRuntimeContext =
  (type: string) =>
  (id: string): EdgeScriptRuntimeContext => {
    const env: Record<string, any> = {};
    let fetch: EdgeScriptFetch | undefined;
    return {
      Type: type,
      id,
      env,
      // The key is already canonical (see `sanitizeKey`). Variables and
      // secrets are both environment variables of the script.
      get: <T>(key: string) => readEnvValue<T>(key),
      set: (key: string, output: Output.Output) =>
        Effect.sync(() => {
          // A secret keeps its `Redacted` wrapper on the outside, so
          // reconcile stores it as an edge script secret; the packed string
          // inside carries the marker `get` rebuilds the `Redacted` from.
          env[key] = output.pipe(Output.map(packEnvValueKeepRedacted));
          return key;
        }),
      serve: <Req = never>(handler: HttpEffect<Req> | Effect.Effect<HttpEffect<Req>>) =>
        Effect.gen(function* () {
          // A plan or deploy only declares the script; nothing is served.
          if (!globalThis.__ALCHEMY_RUNTIME__) return;
          // What Construction provided to itself is what the handler runs
          // with. Each request gets a `Scope` of its own on top: it closes,
          // and the handler's finalizers run, once the response is written
          // (for a streamed body, once the stream ends).
          const services = yield* Effect.context<Req>();
          fetch = EffectHttp.toWebHandlerWith<Req, Req | HttpServerRequest | Scope.Scope, never>(
            services,
          )(safeHttpEffect(handler));
        }),
      exports: Effect.sync(() => (fetch === undefined ? {} : { fetch })),
    };
  };

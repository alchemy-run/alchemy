/**
 * A Worker's own entrypoints, minted from workerd's `ctx.exports` loopback.
 *
 * @internal
 */
import type * as cf from "@cloudflare/workers-types";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { RuntimeContext } from "../../RuntimeContext.ts";
import { fromCloudflareFetcher, type Fetcher } from "./Fetcher.ts";

/**
 * Raised by `ctx.exports.Name(...)` when this Worker has no loopback for the named
 * entrypoint: the name is not an entrypoint exported by the Worker's main
 * module, or `ctx.exports` is unavailable (the `disable_ctx_exports`
 * compatibility flag).
 */
export class EntrypointUnavailableError extends Data.TaggedError("EntrypointUnavailableError")<{
  message: string;
  entrypoint: string;
}> {}

/**
 * Options for minting a loopback stub to one of this Worker's own
 * entrypoints. See {@link WorkerExecutionContext} `exports`.
 */
export interface EntrypointOptions {
  /**
   * Properties the target entrypoint reads from `ctx.props` — via
   * `WorkerExecutionContext.props` in an Effect Worker. Must be
   * structured-cloneable.
   */
  props?: Record<string, unknown>;
}

/**
 * Mint a {@link Fetcher} for an entrypoint of this Worker from workerd's
 * `exports` loopback (`ctx.exports[name]({ props })`), shared by
 * {@link WorkerExecutionContext} and `DurableObjectState`.
 * @internal
 */
export const getLoopbackEntrypoint = (
  exports: cf.ExecutionContext["exports"] | undefined,
  name = "default",
  options?: EntrypointOptions,
): Effect.Effect<Fetcher, EntrypointUnavailableError> =>
  Effect.suspend(() => {
    const loopback = (exports as Record<string, unknown> | undefined)?.[name];
    if (typeof loopback !== "function") {
      return Effect.fail(
        new EntrypointUnavailableError({
          entrypoint: name,
          message:
            exports === undefined
              ? `ctx.exports is not available, so entrypoint "${name}" cannot be ` +
                "minted — remove the `disable_ctx_exports` compatibility flag."
              : `"${name}" is not a WorkerEntrypoint exported by this Worker's main module.`,
        }),
      );
    }
    if (globalThis.__ALCHEMY_WORKER_HTTP_SERVER__ === false) {
      return Effect.fail(
        new EntrypointUnavailableError({
          entrypoint: name,
          message:
            `ctx.exports loopback Fetcher for "${name}" is disabled by ` +
            "`build.runtimeServices.httpServer: false`.",
        }),
      );
    }
    return Effect.succeed(
      fromCloudflareFetcher(
        (loopback as (opts: { props?: Record<string, unknown> }) => cf.Fetcher)({
          props: options?.props ?? {},
        }),
      ),
    );
  });

/**
 * This Worker's own entrypoints, by export name (`default` for the Worker's
 * own Effect handlers): the Effect view of workerd's `ctx.exports`. Calling
 * one mints a stub that delivers `props` as the target's `ctx.props`.
 */
export type EntrypointExports = {
  readonly [name: string]: (
    options?: EntrypointOptions,
  ) => Effect.Effect<Fetcher, EntrypointUnavailableError, RuntimeContext>;
};

/**
 * Build {@link EntrypointExports} over a lookup of workerd's `exports`
 * (resolved when an entry is called, not when it is read).
 * @internal
 */
export const makeEntrypointExports = (
  call: (
    name: string,
    options?: EntrypointOptions,
  ) => Effect.Effect<Fetcher, EntrypointUnavailableError, RuntimeContext>,
): EntrypointExports =>
  new Proxy({} as EntrypointExports, {
    get: (_, name) =>
      typeof name === "string" ? (options?: EntrypointOptions) => call(name, options) : undefined,
  });

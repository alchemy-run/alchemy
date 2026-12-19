/**
 * The Effect view of workerd's Worker Loader binding (Dynamic Workers),
 * shared by every engine whose Workers run on workerd.
 *
 * @internal
 */
import type * as cf from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import type { RuntimeContext } from "../../RuntimeContext.ts";
import { asEffect } from "../../Util/types.ts";
import { fromCloudflareFetcher, type Fetcher } from "./Fetcher.ts";
import type { RpcStubOptions } from "./RpcStub.ts";

/** The code and settings of a Worker loaded at runtime. */
export interface WorkerLoaderWorkerCode {
  compatibilityDate: string;
  compatibilityFlags?: string[];
  allowExperimental?: boolean;
  limits?: cf.workerdResourceLimits;
  mainModule: string;
  modules: Record<string, cf.WorkerLoaderModule | string>;
  env?: any;
  /** Where the loaded Worker's `fetch()` and `connect()` go: `null` gives it no network. */
  globalOutbound?: Fetcher | null;
  tails?: Fetcher[];
  streamingTails?: Fetcher[];
}

export type DynamicWorkerEntrypoint<Shape = unknown> = Fetcher & {
  [K in keyof Shape]: Shape[K];
};

/** A loaded Worker: its default entrypoint and the entrypoints and classes it exports. */
export interface WorkerStub extends Fetcher {
  getEntrypoint<Shape = unknown>(
    name?: string,
    options?: cf.WorkerStubEntrypointOptions,
  ): DynamicWorkerEntrypoint<Shape>;
  /** The native class handle for use with Durable Object facets. */
  getDurableObjectClass: cf.WorkerStub["getDurableObjectClass"];
}

export interface WorkerLoaderClient {
  /**
   * The Worker cached under `name`, loading it with `getCode` when the
   * isolate has none. `null` never caches.
   */
  get<Err = never, Req = never>(
    name: string | null,
    getCode: () => WorkerLoaderWorkerCode | Effect.Effect<WorkerLoaderWorkerCode, Err, Req>,
  ): Effect.Effect<WorkerStub, Err, Req>;
  /** Load `code` into an isolate of its own. */
  load(code: WorkerLoaderWorkerCode): Effect.Effect<WorkerStub, never, RuntimeContext>;
}

/**
 * Convert the Effect-level worker code into the shape the native
 * `env.LOADER.get()` API expects, unwrapping wrapped `Fetcher`s to their raw
 * fetchers. `globalOutbound: null` (disable network access for the
 * dynamic worker) must survive as `null` — `?.raw` alone would coerce it to
 * `undefined`, which the runtime treats as "default outbound", silently
 * re-enabling network access for workers meant to be sandboxed (#746).
 */
const unwrapWorkerLoader = (loader: WorkerLoaderWorkerCode) => ({
  ...loader,
  globalOutbound: loader.globalOutbound === null ? null : loader.globalOutbound?.raw,
  tails: loader.tails?.map((t) => t.raw),
  streamingTails: loader.streamingTails?.map((t) => t.raw),
});

// The engine's stub supplies the RPC shape. We only need the native fetcher here.
interface NativeWorkerStub {
  getEntrypoint(...args: Parameters<cf.WorkerStub["getEntrypoint"]>): cf.Fetcher;
  getDurableObjectClass: cf.WorkerStub["getDurableObjectClass"];
}

/** The client over a native Worker Loader, given the engine's RPC stub. */
export const makeWorkerLoaderClient = (
  loader: {
    get(...args: Parameters<cf.WorkerLoader["get"]>): NativeWorkerStub;
    load(...args: Parameters<cf.WorkerLoader["load"]>): NativeWorkerStub;
  },
  stub: (raw: unknown, options?: RpcStubOptions) => any,
): WorkerLoaderClient => {
  const wrapDynamicWorkerEntrypoint = <Shape>(raw: cf.Fetcher): DynamicWorkerEntrypoint<Shape> =>
    Object.assign(stub(raw), fromCloudflareFetcher(raw));

  const wrapWorkerStub = (raw: NativeWorkerStub): WorkerStub => {
    const defaultEntrypoint = fromCloudflareFetcher(raw.getEntrypoint());
    return {
      ...defaultEntrypoint,
      getEntrypoint: <Shape>(...args: Parameters<cf.WorkerStub["getEntrypoint"]>) =>
        wrapDynamicWorkerEntrypoint<Shape>(raw.getEntrypoint(...args)),
      getDurableObjectClass: (...args) => raw.getDurableObjectClass(...args),
    };
  };

  return {
    load: (options) =>
      Effect.sync(() => wrapWorkerStub(loader.load(unwrapWorkerLoader(options) as never))),
    get: <Err = never, Req = never>(
      name: string | null,
      getCode: () => WorkerLoaderWorkerCode | Effect.Effect<WorkerLoaderWorkerCode, Err, Req>,
    ) =>
      Effect.flatMap(Effect.context<Req>(), (context) =>
        Effect.sync(() =>
          // Native get() returns a WorkerStub, not a Fetcher. The stub's
          // fetcher is getEntrypoint(); wrapping the stub itself as a
          // Fetcher makes worker.fetch throw "fetcher.fetch is not a
          // function" (#1382).
          wrapWorkerStub(
            loader.get(
              name,
              () =>
                asEffect(getCode()).pipe(
                  Effect.map(unwrapWorkerLoader),
                  Effect.runPromiseWith(context),
                ) as never,
            ),
          ),
        ),
      ),
  };
};

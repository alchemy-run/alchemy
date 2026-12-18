import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import { Worker, WorkerEnvironment } from "./Worker.ts";

export interface MemoryCacheProps {
  /**
   * The cache's id: Workers of a pool that name the same id share one
   * cache on each instance.
   * @default the binding's name
   */
  cacheId?: string;
  /**
   * The most keys the cache holds before it evicts the least recently used.
   * @default 1000
   */
  maxKeys?: number;
  /**
   * The largest value the cache keeps, in bytes.
   * @default 1048576
   */
  maxValueSize?: number;
  /**
   * The most the cache's values take together, in bytes.
   * @default 16777216
   */
  maxTotalValueSize?: number;
}

/** What a fallback returns: the value to cache, and when it expires. */
export interface MemoryCacheEntry<T> {
  value: T;
  /** When the entry expires, in milliseconds since the epoch. */
  expiration?: number;
}

export interface MemoryCacheClient {
  /**
   * Read `key`. A miss runs `fallback` once on this instance, however many
   * requests ask for the key at the same time, and caches what it returns.
   * Without a fallback, a miss is `undefined`.
   */
  read<T>(key: string): Effect.Effect<T | undefined, never, RuntimeContext>;
  read<T, E, R>(
    key: string,
    fallback: Effect.Effect<MemoryCacheEntry<T>, E, R>,
  ): Effect.Effect<T, E, R | RuntimeContext>;
}

interface NativeMemoryCache {
  read<T>(
    key: string,
    fallback?: (key: string) => Promise<MemoryCacheEntry<T>>,
  ): Promise<T | undefined>;
}

/**
 * An in-memory cache on each instance of a pool, for values that are
 * expensive to compute and safe to keep for a while: a parsed
 * configuration, a public key set, a rendered fragment.
 *
 * Each instance has a cache of its own, which is empty when the instance
 * starts and is not shared with the other instances. A value you need on
 * every instance, or after a restart, belongs in KV or a Durable Object.
 *
 * ### Caching a value in memory
 * **Example:** A value computed once for each instance
 * ```typescript
 * const cache = yield* Workerd.MemoryCache("CACHE", { maxKeys: 500 });
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     const keys = yield* cache.read(
 *       "jwks",
 *       Effect.succeed({ value: { keys: [] }, expiration: Date.now() + 60_000 }),
 *     );
 *     return yield* HttpServerResponse.json(keys);
 *   }),
 * };
 * ```
 *
 * @binding
 */
export const MemoryCache = Effect.fn("Workerd.MemoryCache")(function* (
  name: string,
  props: MemoryCacheProps = {},
) {
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    yield* (yield* Worker).bind`${name}`({
      bindings: [
        {
          type: "memory_cache",
          name,
          id: props.cacheId ?? name,
          maxKeys: props.maxKeys ?? 1000,
          maxValueSize: props.maxValueSize ?? 1024 * 1024,
          maxTotalValueSize: props.maxTotalValueSize ?? 16 * 1024 * 1024,
        },
      ],
    });
  }
  const env = yield* WorkerEnvironment;
  const native = () => (env as Record<string, NativeMemoryCache>)[name]!;
  const read = <T, E, R>(key: string, fallback?: Effect.Effect<MemoryCacheEntry<T>, E, R>) =>
    fallback === undefined
      ? Effect.promise(() => native().read<T>(key))
      : Effect.scoped(
          Effect.gen(function* () {
            // The fallback runs inside the native call, on this fiber's
            // services; its outcome is carried out as an Exit.
            const run = yield* FiberSet.makeRuntimePromise<R, Exit.Exit<MemoryCacheEntry<T>, E>>();
            let failed: Exit.Failure<MemoryCacheEntry<T>, E> | undefined;
            const value = yield* Effect.promise(() =>
              native()
                .read<T>(key, async () => {
                  const exit = await fallback.pipe(Effect.exit, run);
                  if (Exit.isSuccess(exit)) return exit.value;
                  failed = exit;
                  return Promise.reject(new Error("the fallback failed"));
                })
                .catch(() => undefined),
            );
            return failed === undefined ? (value as T) : yield* Effect.failCause(failed.cause);
          }),
        );
  return { read } as MemoryCacheClient;
});

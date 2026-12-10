import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Worker, WorkerEnvironment } from "./Worker.ts";

export class RateLimitError extends Data.TaggedError("RateLimitError")<{
  message: string;
  cause: unknown;
}> {}

export interface RateLimitProps {
  /**
   * The counter's namespace: limiters with the same id share their counts.
   * @default the binding's name
   */
  namespaceId?: string;
  simple: {
    /** The number of requests allowed within the period. */
    limit: number;
    /** The period, in seconds, over which requests are counted. */
    period: 10 | 60;
  };
}

export interface RateLimitClient {
  /** Effect resolving to the native binding. */
  raw: Effect.Effect<cf.RateLimit, never, RuntimeContext>;
  /** Count a request against `key`, and report whether it is within the limit. */
  limit(
    options: Parameters<cf.RateLimit["limit"]>[0],
  ): Effect.Effect<Awaited<ReturnType<cf.RateLimit["limit"]>>, RateLimitError, RuntimeContext>;
}

/**
 * A rate limiter in the Worker being constructed: `limit({ key })` counts a
 * request against a key and says whether the key is within its limit.
 *
 * Each node counts in its own memory. A limit of 100 on a pool of three
 * nodes admits up to 300, and a node that restarts starts from zero: use
 * it to shed load, and a Durable Object where the count must be exact.
 *
 * ### Limiting requests
 * **Example:** 100 requests a minute for each caller
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const throttle = yield* Workerd.RateLimit("THROTTLE", {
 *       simple: { limit: 100, period: 60 },
 *     });
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const { success } = yield* throttle.limit({
 *           key: request.headers["x-api-key"] ?? "anonymous",
 *         });
 *         return success
 *           ? HttpServerResponse.text("ok")
 *           : HttpServerResponse.text("slow down", { status: 429 });
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export const RateLimit = Effect.fn("Workerd.RateLimit")(function* (
  name: string,
  props: RateLimitProps,
) {
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    yield* (yield* Worker).bind`${name}`({
      bindings: [
        {
          type: "ratelimit",
          name,
          namespace: props.namespaceId ?? name,
          limit: props.simple.limit,
          period: props.simple.period,
        },
      ],
    });
  }
  const env = yield* WorkerEnvironment;
  // Lazy — the binding is not in `env` until the Worker runs.
  const raw = Effect.sync(() => (env as Record<string, cf.RateLimit>)[name]!) as Effect.Effect<
    cf.RateLimit,
    never,
    RuntimeContext
  >;
  return {
    raw,
    limit: (options) =>
      raw.pipe(
        Effect.flatMap((binding) =>
          Effect.tryPromise({
            try: () => binding.limit(options),
            catch: (cause) =>
              new RateLimitError({
                message: Error.isError(cause) ? cause.message : "Unknown RateLimit error",
                cause,
              }),
          }),
        ),
      ),
  } satisfies RateLimitClient;
});

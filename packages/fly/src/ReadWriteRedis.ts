import type { ReadWriteClient } from "@alchemy.run/redis";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Redis } from "./Redis.ts";

/**
 * Bind a {@link Redis} database with read + write access, including raw
 * commands (`send`) and batched commands (`pipeline`).
 *
 * `ReadWriteRedis` is the Context tag, the type, and the callable —
 * `yield* Fly.ReadWriteRedis(Cache)`. Provide {@link ReadWriteRedisHttp}.
 *
 *
 * ### Read and write
 * **Example:** Round-trip a key
 * ```typescript
 * const cache = yield* Fly.ReadWriteRedis(Cache);
 * yield* cache.set("marker", "hello");
 * const value = yield* cache.get("marker");
 * ```
 *
 * ### Raw commands and pipelines
 * **Example:** Run `send` and `pipeline`
 * ```typescript
 * const cache = yield* Fly.ReadWriteRedis(Cache);
 * const echoed = yield* cache.send("ECHO", ["hello"]);
 * const replies = yield* cache.pipeline([
 *   ["SET", "marker", "hello"],
 *   ["GET", "marker"],
 * ]);
 * ```
 *
 * @binding
 * @product Redis
 */
export interface ReadWriteRedis extends Binding.Service<
  ReadWriteRedis,
  "Fly.ReadWriteRedis",
  (redis: Redis) => Effect.Effect<ReadWriteRedisClient>
> {}

export const ReadWriteRedis = Binding.Service<ReadWriteRedis>("Fly.ReadWriteRedis");

export type ReadWriteRedisClient = ReadWriteClient;

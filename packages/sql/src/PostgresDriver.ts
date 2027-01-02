import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type { PoolClient } from "pg";
import type { PgModule, PgPool, PgPoolConfig } from "./internal.ts";

/**
 * Drop `sslmode` and `channel_binding` from a Postgres connection URI. Hosted
 * Postgres URIs (Neon, Fly, PlanetScale) carry `sslmode=require`, which
 * `pg-connection-string` warns about and treats as `verify-full`; set TLS on
 * the client (`ssl: { rejectUnauthorized }`) instead. A string that isn't a
 * URL is returned unchanged.
 */
export const stripSslQueryParams = (uri: string): string => {
  if (!URL.canParse(uri)) return uri;
  const url = new URL(uri);
  url.searchParams.delete("sslmode");
  url.searchParams.delete("channel_binding");
  return url.toString();
};

/**
 * Lazily load the raw `pg` driver (an optional peer dependency of
 * alchemy) with a descriptive failure when it isn't installed. CJS/ESM
 * interop is normalized — callers always get the module's named surface.
 */
export const importPg = (): Promise<PgModule> =>
  import("pg")
    .then((mod) =>
      (mod as { default?: { Pool?: unknown } }).default?.Pool !== undefined
        ? (mod as unknown as { default: PgModule }).default
        : mod,
    )
    .catch((cause) => {
      throw new Error(
        "Failed to load the 'pg' driver. Install the optional peer dependency 'pg' to connect to Postgres.",
        { cause },
      );
    });

/**
 * Open a raw `pg.Pool` on the current `Scope` — `pool.end()` runs when the
 * scope closes. The scope waits up to one second for shutdown.
 * Pair with `makeExecutionMemo` for the one-pool-per-event shape workerd and
 * Lambda require (see `SQL/Postgres.ts` for the effect-sql equivalent).
 *
 * `max` defaults to 1: per-execution pools never need more than one
 * connection.
 */
export const openPostgresPool = (
  url: Effect.Effect<Redacted.Redacted<string>>,
  config?: Omit<PgPoolConfig, "connectionString">,
): Effect.Effect<PgPool, never, Scope.Scope> =>
  Effect.gen(function* () {
    const pg = yield* Effect.promise(importPg);
    const connectionString = Redacted.value(yield* url);
    const { pool } = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const pool = new pg.Pool({ connectionString, max: 1, ...config });
        // pg evicts disconnected idle clients, then emits "error" on the pool.
        // Without a listener that event throws outside the query's Effect.
        const onError = () => undefined;
        const clients = new Set<PoolClient>();
        const onConnect = (client: PoolClient) => clients.add(client);
        const onRemove = (client: PoolClient) => {
          clients.delete(client);
          // pg updates its ended flag after emitting remove for a returned client.
          queueMicrotask(cleanup);
        };
        // end() can resolve before the sockets close. Keep handling errors
        // until pg reports the last removal, even if the scope timed out.
        const cleanup = () => {
          if (pool.ended && clients.size === 0) {
            pool.off("connect", onConnect);
            pool.off("remove", onRemove);
            pool.off("error", onError);
          }
        };
        pool.on("connect", onConnect);
        pool.on("remove", onRemove);
        pool.on("error", onError);
        return { pool, cleanup };
      }),
      ({ pool, cleanup }) =>
        Effect.tryPromise(() => pool.end()).pipe(
          Effect.timeout("1 second"),
          Effect.catch((error) => Effect.logDebug("pg pool end failed", error)),
          Effect.ensuring(Effect.sync(cleanup)),
        ),
    );
    return pool;
  });

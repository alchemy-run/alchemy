import * as Binding from "alchemy/Binding";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import {
  ConnectPostgres,
  PostgresUrlMissing,
  type ConnectPostgresClient,
} from "./ConnectPostgres.ts";
import type { ServiceBinding } from "./MountVolume.ts";
import { type Postgres } from "./Postgres.ts";

const isFlyHost = (value: unknown): value is Resource<string, any, any, ServiceBinding> =>
  typeof value === "object" &&
  value !== null &&
  ((value as { Type?: string }).Type === "Fly.Service" ||
    (value as { Type?: string }).Type === "Fly.Machine");

const nonEmptyUrl = (
  value: Redacted.Redacted<string>,
  name: string,
): Effect.Effect<Redacted.Redacted<string>, PostgresUrlMissing> =>
  Redacted.value(value).length > 0
    ? Effect.succeed(value)
    : Effect.fail(new PostgresUrlMissing({ resourceName: name }));

/**
 * Implementation of {@link ConnectPostgres}. Provide it on the
 * {@link Service} Effect.
 *
 * Registers the cluster attachment for Fly's private network. Alchemy
 * transports each cluster's connection URIs through resource Outputs,
 * so callers do not configure connection-string environment variables.
 *
 *
 * ### Provide the layer
 * **Example:** On a Service
 * ```typescript
 * Effect.gen(function* () {
 *   const conn = yield* Fly.ConnectPostgres(Db);
 *   const db = yield* Drizzle.Postgres(conn.connectionString);
 * }).pipe(Effect.provide(Fly.ConnectPostgresHttp))
 * ```
 *
 * @layer
 * @product Postgres
 * @provides Fly.ConnectPostgres
 */
export const ConnectPostgresHttp = Layer.effect(
  ConnectPostgres,
  Effect.succeed(
    Effect.fn(function* (postgres: Postgres) {
      const name = postgres.LogicalId;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const host = yield* Binding.Host;
        if (isFlyHost(host)) {
          yield* host.bind`${postgres}`({
            postgres: { clusterId: postgres.clusterId },
          });
        }
      }

      const pooled = yield* postgres.pooledConnectionUri;
      const direct = yield* postgres.connectionUri;

      return {
        connectionString: pooled.pipe(Effect.flatMap((value) => nonEmptyUrl(value, name))),
        directConnectionString: direct.pipe(Effect.flatMap((value) => nonEmptyUrl(value, name))),
      } satisfies ConnectPostgresClient;
    }),
  ),
);

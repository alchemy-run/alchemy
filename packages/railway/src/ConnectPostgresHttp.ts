import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ConnectPostgres,
  DATABASE_PUBLIC_URL_SECRET,
  DATABASE_URL_SECRET,
  PostgresUrlMissing,
  connectEnvKeys,
  type ConnectPostgresClient,
} from "./ConnectPostgres.ts";
import { boundUri, envUri, firstUri } from "./internal/ConnectionUri.ts";
import { isRailwayHost } from "./MountVolume.ts";
import type { Postgres } from "./Postgres.ts";

const runtimeOutput = <A>(
  key: string,
  output: Output.Output<A>,
): Effect.Effect<A, never, RuntimeContext> =>
  output.bind(key).pipe(Effect.flatMap((effect) => effect));

/**
 * Implementation of {@link ConnectPostgres}. Provide it on the
 * {@link Service} or {@link Function} Effect.
 *
 * At deploy time this packs the private connection URI onto the host
 * (`RAILWAY_POSTGRES_*`, `DATABASE_URL`). At runtime the client reads them
 * through `Config`.
 *
 *
 * ### Provide the layer
 * **Example:** On a Function or Service
 * ```typescript
 * Effect.gen(function* () {
 *   const conn = yield* Railway.ConnectPostgres(Db);
 *   const db = yield* Drizzle.Postgres(conn.connectionString);
 * }).pipe(Effect.provide(Railway.ConnectPostgresHttp))
 * ```
 *
 * @layer
 * @product Postgres
 * @provides Railway.ConnectPostgres
 */
export const ConnectPostgresHttp = Layer.effect(
  ConnectPostgres,
  Effect.succeed(
    Effect.fn(function* (postgres: Postgres) {
      const keys = connectEnvKeys(postgres);
      const missing = () => new PostgresUrlMissing({ resourceName: postgres.LogicalId });
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const host = yield* Binding.Host;
        if (isRailwayHost(host)) {
          yield* host.bind`${postgres}`({
            env: {
              [keys.pooled]: postgres.connectionUri,
              [keys.direct]: postgres.connectionUri,
              [DATABASE_URL_SECRET]: postgres.connectionUri,
            },
          });
        }
      }

      const fromEnv = (preferDirect: boolean) =>
        firstUri(
          preferDirect
            ? [
                envUri(keys.direct),
                envUri(DATABASE_URL_SECRET),
                envUri(keys.pooled),
                envUri(DATABASE_PUBLIC_URL_SECRET),
              ]
            : [
                envUri(keys.pooled),
                envUri(DATABASE_URL_SECRET),
                envUri(keys.direct),
                envUri(DATABASE_PUBLIC_URL_SECRET),
              ],
          missing,
        );

      if (globalThis.__ALCHEMY_RUNTIME__) {
        return {
          connectionString: fromEnv(false),
          directConnectionString: fromEnv(true),
        } satisfies ConnectPostgresClient;
      }

      const pooled = runtimeOutput(keys.pooled, postgres.connectionUri);
      const direct = runtimeOutput(keys.direct, postgres.connectionUri);

      return {
        connectionString: Effect.gen(function* () {
          const packed = yield* pooled;
          const unpacked = yield* direct;
          return yield* firstUri(
            [
              boundUri(packed),
              envUri(keys.pooled),
              envUri(DATABASE_URL_SECRET),
              boundUri(unpacked),
              envUri(keys.direct),
              envUri(DATABASE_PUBLIC_URL_SECRET),
            ],
            missing,
          );
        }),
        directConnectionString: Effect.gen(function* () {
          const unpacked = yield* direct;
          const packed = yield* pooled;
          return yield* firstUri(
            [
              boundUri(unpacked),
              envUri(keys.direct),
              envUri(DATABASE_URL_SECRET),
              boundUri(packed),
              envUri(keys.pooled),
              envUri(DATABASE_PUBLIC_URL_SECRET),
            ],
            missing,
          );
        }),
      } satisfies ConnectPostgresClient;
    }),
  ),
);

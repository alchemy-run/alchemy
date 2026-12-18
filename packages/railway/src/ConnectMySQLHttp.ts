import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ConnectMySQL,
  MySQLUrlMissing,
  connectEnvKeys,
  type ConnectMySQLClient,
} from "./ConnectMySQL.ts";
import { boundUri, envUri, firstUri } from "./internal/ConnectionUri.ts";
import { isRailwayHost } from "./MountVolume.ts";
import { MYSQL_URL_SECRET, MYSQL_PUBLIC_URL_SECRET, type MySQL } from "./MySQL.ts";

const runtimeOutput = <A>(
  key: string,
  output: Output.Output<A>,
): Effect.Effect<A, never, RuntimeContext> =>
  output.bind(key).pipe(Effect.flatMap((effect) => effect));

/**
 * Implementation of {@link ConnectMySQL}. Provide it on the
 * {@link Service} Effect.
 *
 * At deploy time this packs the private connection URI onto the host
 * (`RAILWAY_MYSQL_*`, `MYSQL_URL`). At runtime the client reads them
 * through `Config`.
 *
 *
 * ### Provide the layer
 * **Example:** On a Service
 * ```typescript
 * Effect.gen(function* () {
 *   const conn = yield* Railway.ConnectMySQL(Db);
 *   const db = yield* Drizzle.MySQL(conn.connectionString);
 * }).pipe(Effect.provide(Railway.ConnectMySQLHttp))
 * ```
 *
 * @layer
 * @product MySQL
 * @provides Railway.ConnectMySQL
 */
export const ConnectMySQLHttp = Layer.effect(
  ConnectMySQL,
  Effect.succeed(
    Effect.fn(function* (mysql: MySQL) {
      const keys = connectEnvKeys(mysql);
      const missing = () => new MySQLUrlMissing({ resourceName: mysql.LogicalId });
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const host = yield* Binding.Host;
        if (isRailwayHost(host)) {
          yield* host.bind`${mysql}`({
            env: {
              [keys.pooled]: mysql.connectionUri,
              [keys.direct]: mysql.connectionUri,
              [MYSQL_URL_SECRET]: mysql.connectionUri,
            },
          });
        }
      }

      const fromEnv = (preferDirect: boolean) =>
        firstUri(
          preferDirect
            ? [
                envUri(keys.direct),
                envUri(MYSQL_URL_SECRET),
                envUri(keys.pooled),
                envUri(MYSQL_PUBLIC_URL_SECRET),
              ]
            : [
                envUri(keys.pooled),
                envUri(MYSQL_URL_SECRET),
                envUri(keys.direct),
                envUri(MYSQL_PUBLIC_URL_SECRET),
              ],
          missing,
        );

      if (globalThis.__ALCHEMY_RUNTIME__) {
        return {
          connectionString: fromEnv(false),
          directConnectionString: fromEnv(true),
        } satisfies ConnectMySQLClient;
      }

      const pooled = runtimeOutput(keys.pooled, mysql.connectionUri);
      const direct = runtimeOutput(keys.direct, mysql.connectionUri);

      return {
        connectionString: Effect.gen(function* () {
          const packed = yield* pooled;
          const unpacked = yield* direct;
          return yield* firstUri(
            [
              boundUri(packed),
              envUri(keys.pooled),
              envUri(MYSQL_URL_SECRET),
              boundUri(unpacked),
              envUri(keys.direct),
              envUri(MYSQL_PUBLIC_URL_SECRET),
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
              envUri(MYSQL_URL_SECRET),
              boundUri(packed),
              envUri(keys.pooled),
              envUri(MYSQL_PUBLIC_URL_SECRET),
            ],
            missing,
          );
        }),
      } satisfies ConnectMySQLClient;
    }),
  ),
);

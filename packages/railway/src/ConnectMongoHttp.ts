import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ConnectMongo,
  MongoUrlMissing,
  connectEnvKeys,
  type ConnectMongoClient,
} from "./ConnectMongo.ts";
import { boundUri, envUri, firstUri } from "./internal/ConnectionUri.ts";
import { MONGO_URL_SECRET, MONGO_PUBLIC_URL_SECRET, type Mongo } from "./Mongo.ts";
import { isRailwayHost } from "./MountVolume.ts";

const runtimeOutput = <A>(
  key: string,
  output: Output.Output<A>,
): Effect.Effect<A, never, RuntimeContext> =>
  output.bind(key).pipe(Effect.flatMap((effect) => effect));

/**
 * Implementation of {@link ConnectMongo}. Provide it on the
 * {@link Service} Effect.
 *
 * At deploy time this packs the private connection URI onto the host
 * (`RAILWAY_MONGO_*`, `MONGO_URL`). At runtime the client reads them
 * through `Config`.
 *
 *
 * ### Provide the layer
 * **Example:** On a Service
 * ```typescript
 * Effect.gen(function* () {
 *   const conn = yield* Railway.ConnectMongo(Db);
 *   const url = yield* conn.connectionString;
 * }).pipe(Effect.provide(Railway.ConnectMongoHttp))
 * ```
 *
 * @layer
 * @product MongoDB
 * @provides Railway.ConnectMongo
 */
export const ConnectMongoHttp = Layer.effect(
  ConnectMongo,
  Effect.succeed(
    Effect.fn(function* (mongo: Mongo) {
      const keys = connectEnvKeys(mongo);
      const missing = () => new MongoUrlMissing({ resourceName: mongo.LogicalId });
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const host = yield* Binding.Host;
        if (isRailwayHost(host)) {
          yield* host.bind`${mongo}`({
            env: {
              [keys.pooled]: mongo.connectionUri,
              [keys.direct]: mongo.connectionUri,
              [MONGO_URL_SECRET]: mongo.connectionUri,
            },
          });
        }
      }

      const fromEnv = (preferDirect: boolean) =>
        firstUri(
          preferDirect
            ? [
                envUri(keys.direct),
                envUri(MONGO_URL_SECRET),
                envUri(keys.pooled),
                envUri(MONGO_PUBLIC_URL_SECRET),
              ]
            : [
                envUri(keys.pooled),
                envUri(MONGO_URL_SECRET),
                envUri(keys.direct),
                envUri(MONGO_PUBLIC_URL_SECRET),
              ],
          missing,
        );

      if (globalThis.__ALCHEMY_RUNTIME__) {
        return {
          connectionString: fromEnv(false),
          directConnectionString: fromEnv(true),
        } satisfies ConnectMongoClient;
      }

      const pooled = runtimeOutput(keys.pooled, mongo.connectionUri);
      const direct = runtimeOutput(keys.direct, mongo.connectionUri);

      return {
        connectionString: Effect.gen(function* () {
          const packed = yield* pooled;
          const unpacked = yield* direct;
          return yield* firstUri(
            [
              boundUri(packed),
              envUri(keys.pooled),
              envUri(MONGO_URL_SECRET),
              boundUri(unpacked),
              envUri(keys.direct),
              envUri(MONGO_PUBLIC_URL_SECRET),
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
              envUri(MONGO_URL_SECRET),
              boundUri(packed),
              envUri(keys.pooled),
              envUri(MONGO_PUBLIC_URL_SECRET),
            ],
            missing,
          );
        }),
      } satisfies ConnectMongoClient;
    }),
  ),
);

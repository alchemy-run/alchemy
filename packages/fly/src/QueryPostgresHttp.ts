import { Credentials } from "@distilled.cloud/fly-io";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { bindFlyApiToken, CredentialsFromAmbientOrEnv } from "./Credentials.ts";
import { DEFAULT_POSTGRES_DATABASE, type Postgres } from "./Postgres.ts";
import { QueryPostgres, type QueryPostgresOptions } from "./QueryPostgres.ts";
import { makeSecretAuth } from "./SecretHttp.ts";

/**
 * HTTP implementation of {@link QueryPostgres}. Provide it on the
 * {@link Service} or Action Effect.
 *
 * ### Provide the layer
 * **Example:** On an Action or Service
 * ```typescript
 * Effect.gen(function* () {
 *   const query = yield* Fly.QueryPostgres(Db);
 *   const result = yield* query("SELECT 1 AS ok");
 *   return result.rows;
 * }).pipe(Effect.provide(Fly.QueryPostgresHttp))
 * ```
 *
 * @layer
 * @product Postgres
 * @provides Fly.QueryPostgres
 */
export const QueryPostgresHttp = Layer.effect(
  QueryPostgres,
  Effect.gen(function* () {
    const context = yield* Effect.context<Credentials | HttpClient.HttpClient>();
    const auth = makeSecretAuth(context, "Fly Postgres query", "30 seconds");

    return Effect.fn(function* (postgres: Postgres) {
      yield* bindFlyApiToken().pipe(Effect.provideContext(context));
      const clusterId = yield* postgres.clusterId;

      return Effect.fn("Fly.QueryPostgres")(function* (
        sql: string,
        options?: QueryPostgresOptions,
      ) {
        const postgres_cluster_id = yield* clusterId;
        return yield* auth.authorize(
          machines.postgresDatabasesQuery({
            postgres_cluster_id,
            database_name: options?.database ?? DEFAULT_POSTGRES_DATABASE,
            sql,
          }),
        );
      });
    });
  }),
).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(CredentialsFromAmbientOrEnv));

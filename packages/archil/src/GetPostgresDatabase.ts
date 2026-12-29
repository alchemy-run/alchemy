import type * as archil from "@distilled.cloud/archil";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ApiAccess } from "./ArchilBindings.ts";
import {
  findPostgresDatabaseByName,
  runtimePostgresNames,
  toConnection,
  type PostgresConnection,
  type PostgresDatabaseUnexpectedResponse,
} from "./internal/postgres.ts";

export type GetPostgresDatabaseError =
  | archil.GetAppInstanceError
  | archil.ListAppInstancesOfAppError
  | PostgresDatabaseUnexpectedResponse;

/**
 * Get a database {@link CreatePostgresDatabase} created on this host, by
 * the name it was created with, with its connection details. Returns
 * `undefined` when there is no such database.
 * @see https://docs.archil.com/apps/postgres
 *
 * ### Reconnecting to a Session's Database
 * **Example:** Find an agent's database without creating one
 * ```typescript
 * const getDatabase = yield* Archil.GetPostgresDatabase();
 * const db = yield* getDatabase(`agent-${session}`);
 * if (db === undefined) {
 *   // the session has no database yet
 * }
 * ```
 *
 * @binding
 * @product Postgres
 */
export interface GetPostgresDatabase extends Binding.Service<
  GetPostgresDatabase,
  "Archil.GetPostgresDatabase",
  () => Effect.Effect<
    (
      name: string,
    ) => Effect.Effect<PostgresConnection | undefined, GetPostgresDatabaseError, RuntimeContext>
  >
> {}

export const GetPostgresDatabase = Binding.Service<GetPostgresDatabase>(
  "Archil.GetPostgresDatabase",
);

/** {@link GetPostgresDatabase} over Archil's HTTP API, usable from any host. */
export const GetPostgresDatabaseHttp = Layer.effect(
  GetPostgresDatabase,
  Effect.gen(function* () {
    const access = yield* ApiAccess;
    return Effect.fn(function* () {
      const authorize = yield* access();
      const { fullName } = yield* runtimePostgresNames();
      return Effect.fn(function* (name: string) {
        const instance = yield* findPostgresDatabaseByName(fullName(name));
        return instance ? yield* toConnection(instance) : undefined;
      }, authorize);
    });
  }),
);

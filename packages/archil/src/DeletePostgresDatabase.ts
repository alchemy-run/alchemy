import type * as archil from "@distilled.cloud/archil";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ApiAccess } from "./ArchilBindings.ts";
import {
  deletePostgresDatabase,
  listPostgresDatabases,
  runtimePostgresNames,
} from "./internal/postgres.ts";

export type DeletePostgresDatabaseError =
  | archil.ListAppInstancesOfAppError
  | archil.DeleteAppInstanceError;

/**
 * Delete a database {@link CreatePostgresDatabase} created on this host,
 * by the name it was created with, and all of its data. Deleting a name
 * that has no database succeeds. Destroying the stack doesn't delete
 * databases created at run time, so delete each when its session ends.
 * @see https://docs.archil.com/apps/postgres
 *
 * ### Cleaning Up
 * **Example:** Delete a session's database when it ends
 * ```typescript
 * const deleteDatabase = yield* Archil.DeletePostgresDatabase();
 * yield* deleteDatabase(`agent-${session}`);
 * ```
 *
 * @binding
 * @product Postgres
 */
export interface DeletePostgresDatabase extends Binding.Service<
  DeletePostgresDatabase,
  "Archil.DeletePostgresDatabase",
  () => Effect.Effect<
    (name: string) => Effect.Effect<void, DeletePostgresDatabaseError, RuntimeContext>
  >
> {}

export const DeletePostgresDatabase = Binding.Service<DeletePostgresDatabase>(
  "Archil.DeletePostgresDatabase",
);

/** {@link DeletePostgresDatabase} over Archil's HTTP API, usable from any host. */
export const DeletePostgresDatabaseHttp = Layer.effect(
  DeletePostgresDatabase,
  Effect.gen(function* () {
    const access = yield* ApiAccess;
    return Effect.fn(function* () {
      const authorize = yield* access();
      const { fullName } = yield* runtimePostgresNames();
      return Effect.fn(function* (name: string) {
        const instances = yield* listPostgresDatabases();
        const found = instances.find((instance) => instance.name === fullName(name));
        if (found) yield* deletePostgresDatabase(found.id);
      }, authorize);
    });
  }),
);

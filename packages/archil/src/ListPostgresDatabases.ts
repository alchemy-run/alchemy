import type * as archil from "@distilled.cloud/archil";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ApiAccess } from "./ArchilBindings.ts";
import { listPostgresDatabases, runtimePostgresNames } from "./internal/postgres.ts";

/** A database {@link ListPostgresDatabases} found, without its secrets. */
export interface PostgresDatabaseSummary {
  /** App instance id (`app-…`). */
  instanceId: string;
  /** Full database name, `<prefix>-<name>`. */
  name: string;
  /** Archil's status for the database, such as `running` or `paused`. */
  status: string;
  /** When the database was created (ISO 8601). */
  createdAt: string;
}

/**
 * List every database {@link CreatePostgresDatabase} created on this host,
 * without secrets: their full names carry the host's owner prefix. Read
 * one's connection details with {@link GetPostgresDatabase}.
 * @see https://docs.archil.com/apps/postgres
 *
 * ### Listing Databases
 * **Example:** Count the databases that are awake
 * ```typescript
 * const listDatabases = yield* Archil.ListPostgresDatabases();
 * const databases = yield* listDatabases();
 * const awake = databases.filter((db) => db.status === "running").length;
 * ```
 *
 * @binding
 * @product Postgres
 */
export interface ListPostgresDatabases extends Binding.Service<
  ListPostgresDatabases,
  "Archil.ListPostgresDatabases",
  () => Effect.Effect<
    () => Effect.Effect<
      PostgresDatabaseSummary[],
      archil.ListAppInstancesOfAppError,
      RuntimeContext
    >
  >
> {}

export const ListPostgresDatabases = Binding.Service<ListPostgresDatabases>(
  "Archil.ListPostgresDatabases",
);

/** {@link ListPostgresDatabases} over Archil's HTTP API, usable from any host. */
export const ListPostgresDatabasesHttp = Layer.effect(
  ListPostgresDatabases,
  Effect.gen(function* () {
    const access = yield* ApiAccess;
    return Effect.fn(function* () {
      const authorize = yield* access();
      const { prefix } = yield* runtimePostgresNames();
      return Effect.fn(function* () {
        const instances = yield* listPostgresDatabases();
        return instances
          .filter((instance) => instance.name?.startsWith(`${prefix}-`))
          .map((instance) => ({
            instanceId: instance.id,
            name: instance.name!,
            status: instance.status,
            createdAt: instance.created_at,
          }));
      }, authorize);
    });
  }),
);

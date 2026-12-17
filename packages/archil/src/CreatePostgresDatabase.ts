import * as archil from "@distilled.cloud/archil";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ApiAccess, runtimeName, runtimePrefix } from "./ArchilBindings.ts";
import {
  deletePostgresDatabase,
  ensurePostgresDatabase,
  findPostgresDatabaseByName,
  listPostgresDatabases,
  MAX_POSTGRES_NAME,
  toConnection,
  type PostgresConnection,
  type PostgresDatabaseUnexpectedResponse,
} from "./internal/postgres.ts";

/** A database a {@link CreatePostgresDatabase} client created, without its secrets. */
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

export type CreatePostgresDatabaseError =
  | archil.CreateAppInstanceError
  | archil.GetAppInstanceError
  | archil.ListAppInstancesOfAppError
  | PostgresDatabaseUnexpectedResponse;

export interface CreatePostgresDatabaseClient {
  /**
   * The name prefix this client puts on every database it creates,
   * `alc-<id>-<hash of stack/stage/id>`.
   */
  readonly prefix: string;
  /**
   * Create a database (or return the one that already has this name),
   * with its connection details. Names are stamped with this binding's
   * prefix, so `create("agent-1")` is the same database on every call.
   * It returns right away; the first connection waits while the database
   * starts.
   */
  create(
    name: string,
  ): Effect.Effect<PostgresConnection, CreatePostgresDatabaseError, RuntimeContext>;
  /** A database this client created, with its connection details, or `undefined`. */
  get(
    name: string,
  ): Effect.Effect<PostgresConnection | undefined, CreatePostgresDatabaseError, RuntimeContext>;
  /** Every database this client created, without secrets. */
  list(): Effect.Effect<
    PostgresDatabaseSummary[],
    archil.ListAppInstancesOfAppError,
    RuntimeContext
  >;
  /** Delete a database this client created, and its data. Deleting a missing one succeeds. */
  delete(
    name: string,
  ): Effect.Effect<
    void,
    archil.ListAppInstancesOfAppError | archil.DeleteAppInstanceError,
    RuntimeContext
  >;
}

/**
 * Create Postgres databases at run time, one per agent, user, or session,
 * by name. A database pauses when nothing is connected and wakes on the
 * next connection, and a paused one is billed only for storage, so a
 * database each costs little while most of them sit idle. Each has its
 * own user, password and disk, so an agent can run any SQL, including
 * schema changes, without reaching another's data.
 *
 * Databases created at run time are not deleted when the stack is
 * destroyed. Archil has no tags, so the owner (`alchemy::stack`,
 * `alchemy::stage`, `alchemy::id`) is a name prefix,
 * `alc-<id>-<hash of stack/stage/id>`: every name this client creates is
 * `<prefix>-<name>`, at most 63 characters, and `prefix` on the client is
 * the value. Use `list` and `delete` to clean them up.
 *
 * Declare a database every session shares with
 * {@link PostgresDatabase} instead.
 * @see https://docs.archil.com/apps/postgres
 *
 * ### A Database per Agent
 * **Example:** Give each agent session its own database
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const databases = yield* Archil.CreatePostgresDatabase();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const session = request.headers["x-session"] ?? "default";
 *         const db = yield* databases.create(`agent-${session}`);
 *         // hand db.connectionString to the agent's Postgres driver
 *         return HttpServerResponse.text(db.host);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Archil.CreatePostgresDatabaseHttp)),
 * ) {}
 * ```
 *
 * ### Cleaning Up
 * **Example:** Delete a session's database when it ends
 * ```typescript
 * const databases = yield* Archil.CreatePostgresDatabase();
 * yield* databases.delete(`agent-${session}`);
 * ```
 *
 * @binding
 * @product Postgres
 */
export interface CreatePostgresDatabase extends Binding.Service<
  CreatePostgresDatabase,
  "Archil.CreatePostgresDatabase",
  () => Effect.Effect<CreatePostgresDatabaseClient>
> {}

export const CreatePostgresDatabase = Binding.Service<CreatePostgresDatabase>(
  "Archil.CreatePostgresDatabase",
);

/** {@link CreatePostgresDatabase} over Archil's HTTP API, usable from any host. */
export const CreatePostgresDatabaseHttp = Layer.effect(
  CreatePostgresDatabase,
  Effect.gen(function* () {
    const access = yield* ApiAccess;
    return Effect.fn(function* () {
      const authorize = yield* access();
      const { prefix } = yield* runtimePrefix("Postgres");
      const fullName = (name: string) => runtimeName(prefix, name, MAX_POSTGRES_NAME);
      return {
        prefix,
        create: (name) =>
          authorize(
            Effect.gen(function* () {
              return yield* toConnection(yield* ensurePostgresDatabase(fullName(name)));
            }),
          ),
        get: (name) =>
          authorize(
            Effect.gen(function* () {
              const instance = yield* findPostgresDatabaseByName(fullName(name));
              return instance ? yield* toConnection(instance) : undefined;
            }),
          ),
        list: () =>
          authorize(
            Effect.gen(function* () {
              const instances = yield* listPostgresDatabases();
              return instances
                .filter((instance) => instance.name?.startsWith(`${prefix}-`))
                .map((instance) => ({
                  instanceId: instance.id,
                  name: instance.name!,
                  status: instance.status,
                  createdAt: instance.created_at,
                }));
            }),
          ),
        delete: (name) =>
          authorize(
            Effect.gen(function* () {
              const instances = yield* listPostgresDatabases();
              const found = instances.find((instance) => instance.name === fullName(name));
              if (found) yield* deletePostgresDatabase(found.id);
            }),
          ),
      } satisfies CreatePostgresDatabaseClient;
    });
  }),
);

import type * as archil from "@distilled.cloud/archil";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ApiAccess } from "./ArchilBindings.ts";
import {
  ensurePostgresDatabase,
  runtimePostgresNames,
  toConnection,
  type PostgresConnection,
  type PostgresDatabaseUnexpectedResponse,
} from "./internal/postgres.ts";

export type CreatePostgresDatabaseError =
  | archil.CreateAppInstanceError
  | archil.GetAppInstanceError
  | archil.ListAppInstancesOfAppError
  | PostgresDatabaseUnexpectedResponse;

/**
 * Create Postgres databases at run time, one per agent, user, or session,
 * by name. Creating a name that already exists returns that database, so
 * `create("agent-1")` is the same database on every call. It returns
 * right away with the connection details; the first connection waits
 * while the database starts.
 *
 * A database pauses when nothing is connected and wakes on the next
 * connection, and a paused one is billed only for storage, so a database
 * each costs little while most of them sit idle. Each has its own user,
 * password and disk, so an agent can run any SQL, including schema
 * changes, without reaching another's data.
 *
 * Databases created at run time are not deleted when the stack is
 * destroyed. Archil has no tags, so the owner (`alchemy::stack`,
 * `alchemy::stage`, `alchemy::id`) is a name prefix,
 * `alc-<id>-<hash of stack/stage/id>`: every name is stored as
 * `<prefix>-<name>`, at most 63 characters.
 * {@link GetPostgresDatabase}, {@link ListPostgresDatabases} and
 * {@link DeletePostgresDatabase} on the same host use the same prefix,
 * so they reach the databases this binding creates.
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
 *     const createDatabase = yield* Archil.CreatePostgresDatabase();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const session = request.headers["x-session"] ?? "default";
 *         const db = yield* createDatabase(`agent-${session}`);
 *         // hand db.connectionString to the agent's Postgres driver
 *         return HttpServerResponse.text(db.host);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Archil.CreatePostgresDatabaseHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Postgres
 */
export interface CreatePostgresDatabase extends Binding.Service<
  CreatePostgresDatabase,
  "Archil.CreatePostgresDatabase",
  () => Effect.Effect<
    (name: string) => Effect.Effect<PostgresConnection, CreatePostgresDatabaseError, RuntimeContext>
  >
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
      const { fullName } = yield* runtimePostgresNames();
      return Effect.fn(function* (name: string) {
        return yield* toConnection(yield* ensurePostgresDatabase(fullName(name)));
      }, authorize);
    });
  }),
);

import { makeDeferredClient } from "@alchemy.run/sql/DeferredClient";
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Sql from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { DurableObjectState } from "./DurableObjectState.ts";

/**
 * Options forwarded to `@effect/sql-sqlite-do`'s `SqliteClient` (everything
 * except the storage, which is the Durable Object's own).
 */
export type DurableObjectConfig = Omit<SqliteClient.SqliteClientConfig, "db" | "storage">;

/**
 * Open an `@effect/sql-sqlite-do` client over the Durable Object's own
 * SQLite storage. Resolve it in the object's outer Effect and use it from
 * any method:
 *
 * ```typescript
 * import * as SQL from "@alchemy.run/cloudflare/Workers/SQL";
 *
 * export class Notes extends Cloudflare.DurableObject<Notes>()(
 *   "Notes",
 *   Effect.gen(function* () {
 *     const sql = yield* SQL.DurableObject();
 *     return Effect.succeed({
 *       list: () => sql`SELECT * FROM notes`.pipe(Effect.orDie),
 *     });
 *   }),
 * ) {}
 * ```
 *
 * `` sql`...` ``, `sql.insert` and `sql.and` build and compile statements
 * without the storage. Running a statement reaches it, so a plan or a deploy
 * never does.
 *
 * @binding
 * @title SQL
 */
export const DurableObject = Effect.fn(function* (config?: DurableObjectConfig) {
  const state = yield* DurableObjectState;
  const { client } = yield* makeDeferredClient({
    driver: "sqlite-do",
    compiler: Statement.makeCompilerSqlite(config?.transformQueryNames),
    transformRows: config?.transformResultNames
      ? Statement.defaultTransforms(config.transformResultNames).array
      : undefined,
    spanAttributes: [...Object.entries(config?.spanAttributes ?? {}), ["db.system.name", "sqlite"]],
    connect: Effect.suspend(() =>
      SqliteClient.make({ ...config, storage: state.raw.storage }).pipe(
        Effect.provideServiceEffect(Reactivity.Reactivity, Reactivity.make),
      ),
    ),
  });
  return client;
});

/**
 * Provide the Durable Object's SQLite storage as the generic `SqlClient`
 * service, so a service written against `SqlClient.SqlClient` runs on it.
 * Provide it to the object's outer Effect:
 *
 * ```typescript
 * export class Notes extends Cloudflare.DurableObject<Notes>()(
 *   "Notes",
 *   Effect.gen(function* () {
 *     const notes = yield* NotesRepo;
 *     return Effect.succeed({ list: () => notes.list });
 *   }).pipe(Effect.provide(NotesRepoLive.pipe(Layer.provide(SQL.DurableObjectLayer())))),
 * ) {}
 * ```
 *
 * The layer builds at Construction phase without touching the storage (see
 * {@link DurableObject}).
 */
export const DurableObjectLayer = (config?: DurableObjectConfig) =>
  Layer.effect(Sql.SqlClient, DurableObject(config));

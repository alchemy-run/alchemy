import {
  applySqlMigrationSnapshot,
  makeSyncSqlExecutor,
  type SqlMigrationSnapshot,
} from "@alchemy.run/sql/Migrations/Embedded";
import {
  captureSqlMigrations,
  type SqlMigrationsInput,
} from "@alchemy.run/sql/Migrations/EmbeddedCapture";
import type {
  MigrationError,
  MigrationHistoryConflictError,
} from "@alchemy.run/sql/Migrations/Format";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { DurableObjectState } from "./DurableObjectState.ts";
import { Worker } from "./Worker.ts";

export type { SqlMigrationSnapshot } from "@alchemy.run/sql/Migrations/Embedded";
export type { SqlMigrationsInput } from "@alchemy.run/sql/Migrations/EmbeddedCapture";

/** A set of migrations captured into a Worker's bundle. */
export interface SqlMigrations extends SqlMigrationSnapshot {
  /** Apply every migration the instance's database has not run yet. */
  readonly apply: () => Effect.Effect<
    void,
    MigrationError | MigrationHistoryConflictError,
    DurableObjectState | RuntimeContext
  >;
}

const applySqlMigrations: (
  migrations: SqlMigrationSnapshot,
) => Effect.Effect<
  void,
  MigrationError | MigrationHistoryConflictError,
  DurableObjectState | RuntimeContext
> = Effect.fn("Workerd.SqlMigrations.apply")(function* (migrations) {
  const { raw } = yield* DurableObjectState;
  yield* applySqlMigrationSnapshot(migrations, makeSyncSqlExecutor(raw.storage as any));
});

/**
 * Migrations for a Durable Object's SQLite database. Load them in the
 * class's outer Effect, which captures the files into the Worker's bundle
 * when it deploys, and apply them in the inner Effect, which runs the ones
 * an instance has not run yet each time it is activated.
 *
 * It takes a directory of `.sql` files, a drizzle-kit or Prisma migrations
 * directory, or `{ dir, table?, source? }`. Durable Objects run SQLite, so a
 * drizzle source can name a custom `table` but not `schema`; Prisma and
 * wrangler sources are also supported.
 *
 * ### Migrating an instance's database
 * **Example:** Committed migrations, applied on activation
 * ```typescript
 * export default class Notes extends Workerd.DurableObject<Notes>()(
 *   "Notes",
 *   Effect.gen(function* () {
 *     const state = yield* Workerd.DurableObjectState;
 *     const migrations = yield* Workerd.SqlMigrations("./migrations");
 *
 *     return Effect.gen(function* () {
 *       yield* migrations.apply().pipe(Effect.orDie);
 *       return {
 *         add: (text: string) =>
 *           state.storage.sql.exec("INSERT INTO notes (text) VALUES (?)", text),
 *       };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * @binding
 * @product Durable Objects
 * @category Storage & Databases
 */
export const SqlMigrations = Effect.fn("Workerd.SqlMigrations")(function* (
  input: SqlMigrationsInput,
) {
  const snapshot = yield* captureSqlMigrations(input, Worker);
  return { ...snapshot, apply: () => applySqlMigrations(snapshot) } satisfies SqlMigrations;
});

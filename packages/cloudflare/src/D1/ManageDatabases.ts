import type * as d1 from "@distilled.cloud/cloudflare/d1";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { StackContext } from "alchemy/StackContext";
import * as Effect from "effect/Effect";
import { scopedPrefix } from "../internal/ScopedName.ts";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { D1ImportError } from "./ImportDatabase.ts";
import type { D1Database, D1TokenOptions } from "./ReadD1Metadata.ts";
import { WriteD1, type CreateDatabaseOptions } from "./WriteD1.ts";

/** A database {@link ManageDatabases} made. */
export interface ManagedDatabase {
  /** The name the database was made under, without the scope's prefix. */
  name: string;
  /** The database's name on Cloudflare: the scope's prefix and {@link name}. */
  databaseName: string;
  /** The database's id. A script binds it by this. */
  id: string;
  /** When the database was made. */
  createdOn: string;
}

/** Options for {@link ManageDatabasesClient.create}. */
export interface CreateManagedDatabaseOptions extends CreateDatabaseOptions {
  /**
   * Seed the new database with a copy of another's schema and data: an
   * export of it, imported into the new one, as the `Database` resource's
   * `clone` does.
   */
  clone?: { databaseId: string };
}

/**
 * The typed errors of the D1 operations the client calls. A `clone` can fail
 * importing with `D1ImportError`. With a `token` secret, reading it can fail
 * with `SecretError`.
 */
export type ManageDatabasesError =
  | SecretError
  | D1ImportError
  | d1.CreateDatabaseError
  | d1.ListDatabasesError
  | d1.DeleteDatabaseError
  | d1.ExportDatabaseError
  | d1.ImportDatabaseError;

export interface ManageDatabasesClient {
  /**
   * Make a database, seeded from another with `clone`. A database of that
   * name already in the scope fails with `DatabaseAlreadyExists`, which `get`
   * can follow.
   */
  create(
    name: string,
    options?: CreateManagedDatabaseOptions,
  ): Effect.Effect<ManagedDatabase, ManageDatabasesError, RuntimeContext>;
  /** Look a database up by name; `undefined` when the scope holds none. */
  get(
    name: string,
  ): Effect.Effect<ManagedDatabase | undefined, ManageDatabasesError, RuntimeContext>;
  /** List the databases in the scope. */
  list(): Effect.Effect<ManagedDatabase[], ManageDatabasesError, RuntimeContext>;
  /** Delete a database and its data. Deleting a missing database succeeds. */
  delete(name: string): Effect.Effect<void, ManageDatabasesError, RuntimeContext>;
}

/** A database's name is short and DNS-like; the prefix leaves at least 32 characters for a name. */
const MAX_PREFIX_LENGTH = 32;

/**
 * Make, find, list and delete D1 databases at runtime under a name prefix of
 * their own, for example one per customer, seeded from a template database
 * with `clone`. It is built on the {@link WriteD1} binding, so provide
 * `WriteD1Http`; the Worker's token is granted `D1 Write` on the account.
 *
 * A database carries no tags and has no parent, so every database it makes
 * is named `s<hash>-<stack>-<scope>-<stage>-<name>` (a fixed-length hash of
 * the stack, scope and stage leads, so no scope's prefix begins another's;
 * the readable part is lowercased and cut to fit), and `get`, `list` and
 * `delete` only ever address names in that scope: a database it didn't make
 * is never listed or deleted. The token itself can still change any
 * database on the account, since Cloudflare scopes `D1 Write` no finer.
 *
 * ### Database per tenant
 * **Example:** Make a tenant's database from a template database
 * ```typescript
 * Effect.gen(function* () {
 *   const databases = yield* Cloudflare.D1.ManageDatabases("tenants");
 *   const seed = yield* TemplateDatabase;
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const db = yield* databases.create("acme", { clone: { databaseId: yield* seed.databaseId } });
 *       return HttpServerResponse.text(db.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.D1.WriteD1Http));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the `D1 Write` token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "D1_TOKEN" });
 * const databases = yield* Cloudflare.D1.ManageDatabases("tenants", { token });
 * ```
 */
export const ManageDatabases = Effect.fn(function* (scope: string, options?: D1TokenOptions) {
  // The stack and stage name each database; the same at deploy and in the Worker.
  const stack = yield* StackContext;
  const write = yield* WriteD1(options);
  const prefix = scopedPrefix({ stack: stack.name, scope, stage: stack.stage }, MAX_PREFIX_LENGTH);

  const toManaged = (db: D1Database): ManagedDatabase => ({
    name: db.name.slice(prefix.length),
    databaseName: db.name,
    id: db.id,
    createdOn: db.createdOn,
  });

  /** A database in scope by exact name: the API finds by id, so the name is looked up. */
  const find = (name: string) =>
    Effect.map(write.listDatabases({ name: `${prefix}${name}` }), (dbs) =>
      dbs.find((db) => db.name === `${prefix}${name}`),
    );

  const client: ManageDatabasesClient = {
    create: Effect.fn(function* (name, createOptions) {
      const created = yield* write.createDatabase(`${prefix}${name}`, {
        jurisdiction: createOptions?.jurisdiction,
        primaryLocationHint: createOptions?.primaryLocationHint,
      });
      if (createOptions?.clone) {
        yield* write
          .cloneDatabase({
            sourceDatabaseId: createOptions.clone.databaseId,
            targetDatabaseId: created.id,
          })
          .pipe(
            // A half-seeded database must not stay: a retried create would
            // find it (`DatabaseAlreadyExists`) and run unseeded. The clone's
            // error is the result; a delete that fails too is logged, since
            // the database is then left behind.
            Effect.onError(() =>
              write
                .deleteDatabase(created.id)
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logError(
                      `D1.ManageDatabases: the clone into ${created.name} failed and its database (${created.id}) couldn't be deleted`,
                      cause,
                    ),
                  ),
                ),
            ),
          );
      }
      return toManaged(created);
    }),
    get: (name) => Effect.map(find(name), (db) => db && toManaged(db)),
    list: () =>
      Effect.map(write.listDatabases({ name: prefix }), (dbs) =>
        // The name filter matches anywhere in a name; only the prefix is the scope.
        dbs.filter((db) => db.name.startsWith(prefix)).map(toManaged),
      ),
    delete: Effect.fn(function* (name) {
      const db = yield* find(name);
      if (db !== undefined) yield* write.deleteDatabase(db.id);
    }),
  };
  return client;
});

import type * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { D1ImportError } from "./ImportDatabase.ts";

/** A database the binding made. */
export interface ManagedDatabase {
  /** The name the database was made under, without the binding's prefix. */
  name: string;
  /** The database's name on Cloudflare: the binding's prefix and {@link name}. */
  databaseName: string;
  /** The database's id. A script binds it by this. */
  id: string;
  /** When the database was made. */
  createdOn: string;
}

/** Options for {@link ManageDatabasesClient.create}: the D1 `Database` resource's own. */
export interface CreateDatabaseOptions {
  /** Where the database's data may live; set only at creation. */
  jurisdiction?: "eu" | "fedramp";
  /** Where to create the database's primary, when no jurisdiction pins it. */
  primaryLocationHint?: "wnam" | "enam" | "weur" | "eeur" | "apac" | "oc";
  /**
   * Seed the new database with a copy of another's schema and data: an
   * export of it, imported into the new one, as the `Database` resource's
   * `clone` does.
   */
  clone?: { databaseId: string };
}

/**
 * The typed errors of the D1 operations the client calls. A `clone` can fail
 * importing with `D1ImportError`. With {@link ManageDatabasesOptions.token},
 * reading the token can fail with `SecretError`.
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
   * name already in the binding's scope fails with `DatabaseAlreadyExists`,
   * which `get` can follow.
   */
  create(
    name: string,
    options?: CreateDatabaseOptions,
  ): Effect.Effect<ManagedDatabase, ManageDatabasesError, RuntimeContext>;
  /** Look a database up by name; `undefined` when the binding's scope holds none. */
  get(
    name: string,
  ): Effect.Effect<ManagedDatabase | undefined, ManageDatabasesError, RuntimeContext>;
  /** List the databases in the binding's scope. */
  list(): Effect.Effect<ManagedDatabase[], ManageDatabasesError, RuntimeContext>;
  /** Delete a database and its data. Deleting a missing database succeeds. */
  delete(name: string): Effect.Effect<void, ManageDatabasesError, RuntimeContext>;
}

/** Options for {@link ManageDatabases}. */
export interface ManageDatabasesOptions {
  /**
   * A Secrets Store secret holding an API token granted `D1 Write` on the
   * account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker, which
   * needs a deploy credential that can create API tokens, and keeps the
   * token's value in the stack's state.
   */
  token?: Secret;
}

/**
 * Let a Worker make, find, list and delete D1 databases at runtime. Use it to
 * give each customer a database of their own, seeded from a template
 * database with `clone`.
 *
 * A database carries no tags and has no parent, so the binding names every
 * database it makes `s<hash>-<stack>-<scope>-<stage>-<name>` (a fixed-length hash
 * of the stack, scope and stage leads, so no scope's prefix begins another's;
 * the readable part is lowercased and cut to fit), and `get`,
 * `list` and `delete` only ever address names in that scope: a database the
 * binding didn't make is never listed or deleted.
 *
 * The Worker calls the Cloudflare API with a token granted `D1 Write` on the
 * account: no grant reaches a database that doesn't exist yet, so the token
 * can change any database on the account. It never reaches a Worker calling
 * this one's RPC members.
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
 * }).pipe(Effect.provide(Cloudflare.D1.ManageDatabasesHttp));
 * ```
 *
 * @binding
 * @product D1
 * @category Storage
 */
export interface ManageDatabases extends Binding.Service<
  ManageDatabases,
  "Cloudflare.D1.ManageDatabases",
  (scope: string, options?: ManageDatabasesOptions) => Effect.Effect<ManageDatabasesClient>
> {}

export const ManageDatabases = Binding.Service<ManageDatabases>("Cloudflare.D1.ManageDatabases");

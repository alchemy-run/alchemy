import * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { D1ImportError } from "./ImportDatabase.ts";
import type { D1Database, D1TokenOptions, ReadD1MetadataClient } from "./ReadD1Metadata.ts";

/** Options for {@link WriteD1Client.createDatabase}: the D1 `Database` resource's own. */
export interface CreateDatabaseOptions {
  /** Where the database's data may live; set only at creation. */
  jurisdiction?: "eu" | "fedramp";
  /** Where to create the database's primary, when no jurisdiction pins it. */
  primaryLocationHint?: "wnam" | "enam" | "weur" | "eeur" | "apac" | "oc";
}

/**
 * The account-level D1 operations `D1 Write` allows. It also allows reading
 * the account's databases, so the client has {@link ReadD1MetadataClient}'s
 * members too.
 */
export interface WriteD1Client extends ReadD1MetadataClient {
  /** Make a database. A name already taken fails with `DatabaseAlreadyExists`. */
  createDatabase(
    name: string,
    options?: CreateDatabaseOptions,
  ): Effect.Effect<D1Database, d1.CreateD1Error | SecretError, RuntimeContext>;
  /** Delete a database and its data. Deleting a missing database succeeds. */
  deleteDatabase(
    databaseId: string,
  ): Effect.Effect<void, d1.DeleteD1Error | SecretError, RuntimeContext>;
  /**
   * Copy another database's schema and data into an empty target: an export
   * of the source, reordered so parent tables exist before child rows and
   * imported into the target, as the `Database` resource's `clone` does. The
   * target must be empty; importing into a database that already has the
   * dump's tables fails. Source and target must differ.
   */
  cloneDatabase(options: {
    sourceDatabaseId: string;
    targetDatabaseId: string;
  }): Effect.Effect<
    void,
    d1.ExportD1Error | d1.ImportD1Error | D1ImportError | SecretError,
    RuntimeContext
  >;
}

/**
 * Make, clone and delete the account's D1 databases at runtime. Grants the
 * `D1 Write` permission group on the account and nothing more.
 *
 * Cloudflare scopes `D1 Write` to the whole account (no grant reaches a
 * database that doesn't exist yet), so the token can change any database on
 * it.
 *
 * ### Make a database at runtime
 * **Example:** Create and delete a database from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const d1 = yield* Cloudflare.D1.WriteD1();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const db = yield* d1.createD1("scratch");
 *       yield* d1.deleteD1(db.id);
 *       return HttpServerResponse.text(db.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.D1.WriteD1Http));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "D1_TOKEN" });
 * const d1 = yield* Cloudflare.D1.WriteD1({ token });
 * ```
 *
 * @binding
 * @product D1
 * @category Storage
 */
export interface WriteD1 extends Binding.Service<
  WriteD1,
  "Cloudflare.D1.WriteD1",
  (options?: D1TokenOptions) => Effect.Effect<WriteD1Client>
> {}

export const WriteD1 = Binding.Service<WriteD1>("Cloudflare.D1.WriteD1");

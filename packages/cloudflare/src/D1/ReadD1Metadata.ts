import type * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** A D1 database on the account, as the D1 API lists it. */
export interface D1Database {
  /** The database's id. A script binds it by this. */
  id: string;
  /** The database's name on Cloudflare. */
  name: string;
  /** When the database was made, as an ISO 8601 timestamp. */
  createdOn: string;
}

/** Options shared by the account-level D1 bindings. */
export interface D1TokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

export interface ReadD1MetadataClient {
  /** Read a database by id; `undefined` when the account has none with that id. */
  getDatabase(
    databaseId: string,
  ): Effect.Effect<D1Database | undefined, d1.GetDatabaseError | SecretError, RuntimeContext>;
  /**
   * List the account's databases, every page. `name` keeps those whose name
   * contains it, as the D1 API filters.
   */
  listDatabases(options?: {
    name?: string;
  }): Effect.Effect<D1Database[], d1.ListDatabasesError | SecretError, RuntimeContext>;
}

/**
 * Read the account's D1 databases (names, ids, creation times) at runtime,
 * never their data. Grants the `D1 Metadata Read` permission group on the
 * account and nothing more.
 *
 * ### Find a database by name
 * **Example:** List the account's databases from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const d1 = yield* Cloudflare.D1.ReadD1Metadata();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const databases = yield* d1.listDatabases({ name: "tenant-" });
 *       return yield* HttpServerResponse.json(databases);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.D1.ReadD1MetadataHttp));
 * ```
 *
 * @binding
 * @product D1
 * @category Storage
 */
export interface ReadD1Metadata extends Binding.Service<
  ReadD1Metadata,
  "Cloudflare.D1.ReadD1Metadata",
  (options?: D1TokenOptions) => Effect.Effect<ReadD1MetadataClient>
> {}

export const ReadD1Metadata = Binding.Service<ReadD1Metadata>("Cloudflare.D1.ReadD1Metadata");

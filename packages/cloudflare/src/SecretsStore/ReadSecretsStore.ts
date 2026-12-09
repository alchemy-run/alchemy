import type * as secretsStore from "@distilled.cloud/cloudflare/secrets-store";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "./ReadSecret.ts";
import type { Secret } from "./Secret.ts";

/** A Secrets Store on the account. */
export interface SecretsStoreInfo {
  /** The store's id. */
  id: string;
  /** The store's name. */
  name: string;
}

/**
 * A secret in a store, as the Secrets Store API describes it. The API never
 * returns a secret's value.
 */
export interface StoreSecretInfo {
  /** The secret's id. */
  id: string;
  /** The secret's name. A script binds it by this. */
  name: string;
  /** The store the secret is in. */
  storeId: string;
  /** Whether the secret is ready to use. */
  status: "pending" | "active" | "deleted";
  /** Freeform text describing the secret. */
  comment: string | undefined;
  /** When the secret last changed, as an ISO 8601 timestamp. */
  modified: string;
}

/** Options shared by the account-level Secrets Store bindings. */
export interface SecretsStoreTokenOptions {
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

/** The account-level reads `Secrets Store Read` allows: names and metadata, never values. */
export interface ReadSecretsStoreClient {
  /** List the account's stores. */
  listStores(): Effect.Effect<
    SecretsStoreInfo[],
    secretsStore.ListStoresError | SecretError,
    RuntimeContext
  >;
  /**
   * List a store's secrets, every page. `search` keeps those whose name or
   * comment contains it, as the API filters.
   */
  listSecrets(
    storeId: string,
    options?: { search?: string },
  ): Effect.Effect<
    StoreSecretInfo[],
    secretsStore.ListStoreSecretsError | SecretError,
    RuntimeContext
  >;
  /** Read a secret's metadata by id; `undefined` when the store has none with that id. */
  getSecret(
    storeId: string,
    secretId: string,
  ): Effect.Effect<
    StoreSecretInfo | undefined,
    secretsStore.GetStoreSecretError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's Secrets Stores and their secrets' names and metadata at
 * runtime. The API never returns a secret's value; to use one in a Worker,
 * bind it with `Cloudflare.SecretsStore.ReadSecret`. Grants the
 * `Secrets Store Read` permission group on the account and nothing more.
 *
 * ### List a store's secrets
 * **Example:** Find the secrets for a tenant
 * ```typescript
 * Effect.gen(function* () {
 *   const stores = yield* Cloudflare.SecretsStore.ReadSecretsStore();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const [store] = yield* stores.listStores();
 *       const secrets = yield* stores.listSecrets(store.id, { search: "TENANT_ACME" });
 *       return yield* HttpServerResponse.json(secrets);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.SecretsStore.ReadSecretsStoreHttp));
 * ```
 *
 * @binding
 * @product Secrets Store
 * @category Storage & Databases
 */
export interface ReadSecretsStore extends Binding.Service<
  ReadSecretsStore,
  "Cloudflare.SecretsStore.ReadSecretsStore",
  (options?: SecretsStoreTokenOptions) => Effect.Effect<ReadSecretsStoreClient>
> {}

export const ReadSecretsStore = Binding.Service<ReadSecretsStore>(
  "Cloudflare.SecretsStore.ReadSecretsStore",
);

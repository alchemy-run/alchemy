import type * as secretsStore from "@distilled.cloud/cloudflare/secrets-store";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { SecretError } from "./ReadSecret.ts";
import type {
  ReadSecretsStoreClient,
  SecretsStoreTokenOptions,
  StoreSecretInfo,
} from "./ReadSecretsStore.ts";

/** Options for {@link WriteSecretsStoreClient.createSecret}. */
export interface CreateStoreSecretOptions {
  /** Freeform text describing the secret. */
  comment?: string;
  /**
   * The services that may use the secret, e.g. `["workers"]`.
   * @default the store's scopes
   */
  scopes?: string[];
}

/** Changes for {@link WriteSecretsStoreClient.updateSecret}. */
export interface UpdateStoreSecretOptions extends CreateStoreSecretOptions {
  /** A new value for the secret. */
  value?: Redacted.Redacted<string>;
}

/**
 * The account-level operations `Secrets Store Write` allows, with
 * {@link ReadSecretsStoreClient}'s reads.
 */
export interface WriteSecretsStoreClient extends ReadSecretsStoreClient {
  /** Add a secret to a store. A name already taken fails with `SecretNameAlreadyExists`. */
  createSecret(
    storeId: string,
    name: string,
    value: Redacted.Redacted<string>,
    options?: CreateStoreSecretOptions,
  ): Effect.Effect<
    StoreSecretInfo,
    secretsStore.CreateStoreSecretError | SecretError,
    RuntimeContext
  >;
  /** Change a secret's value, comment or scopes. */
  updateSecret(
    storeId: string,
    secretId: string,
    changes: UpdateStoreSecretOptions,
  ): Effect.Effect<
    StoreSecretInfo,
    secretsStore.PatchStoreSecretError | SecretError,
    RuntimeContext
  >;
  /** Delete a secret. Deleting a missing secret succeeds. */
  deleteSecret(
    storeId: string,
    secretId: string,
  ): Effect.Effect<void, secretsStore.DeleteStoreSecretError | SecretError, RuntimeContext>;
}

/**
 * Add, change and delete secrets in the account's Secrets Stores at runtime,
 * for example an API key per customer. Grants the `Secrets Store Write`
 * permission group on the account and nothing more.
 *
 * Cloudflare scopes the group to the whole account, so the token can change
 * any secret in any store. Values are write-only: no binding reads them back
 * over the API. To only list secrets, use `ReadSecretsStore`.
 *
 * ### Store a secret at runtime
 * **Example:** Save a customer's API key
 * ```typescript
 * Effect.gen(function* () {
 *   const stores = yield* Cloudflare.SecretsStore.WriteSecretsStore();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const secret = yield* stores.createSecret(
 *         storeId,
 *         "TENANT_ACME_API_KEY",
 *         Redacted.make(apiKey),
 *         { scopes: ["workers"] },
 *       );
 *       return HttpServerResponse.text(secret.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.SecretsStore.WriteSecretsStoreHttp));
 * ```
 *
 * @binding
 * @product Secrets Store
 * @category Storage & Databases
 */
export interface WriteSecretsStore extends Binding.Service<
  WriteSecretsStore,
  "Cloudflare.SecretsStore.WriteSecretsStore",
  (options?: SecretsStoreTokenOptions) => Effect.Effect<WriteSecretsStoreClient>
> {}

export const WriteSecretsStore = Binding.Service<WriteSecretsStore>(
  "Cloudflare.SecretsStore.WriteSecretsStore",
);

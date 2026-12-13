import type * as kv from "@distilled.cloud/cloudflare/kv";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type {
  KVNamespaceInfo,
  KVStorageTokenOptions,
  ReadStorageMetadataClient,
} from "./ReadStorageMetadata.ts";

/** Options for {@link WriteStorageClient.createNamespace}. */
export interface CreateKVNamespaceOptions {
  /** Where the namespace's data may live; set only at creation. */
  jurisdiction?: kv.CreateNamespaceRequest["jurisdiction"];
}

/**
 * The account-level KV operations `Workers KV Storage Write` allows, with
 * {@link ReadStorageMetadataClient}'s reads.
 */
export interface WriteStorageClient extends ReadStorageMetadataClient {
  /** Make a namespace. A title already taken fails with `NamespaceTitleAlreadyExists`. */
  createNamespace(
    title: string,
    options?: CreateKVNamespaceOptions,
  ): Effect.Effect<KVNamespaceInfo, kv.CreateNamespaceError | SecretError, RuntimeContext>;
  /** Delete a namespace and its keys. Deleting a missing namespace succeeds. */
  deleteNamespace(
    namespaceId: string,
  ): Effect.Effect<void, kv.DeleteNamespaceError | SecretError, RuntimeContext>;
}

/**
 * Make and delete the account's KV namespaces at runtime. Grants the
 * `Workers KV Storage Write` permission group on the account and nothing
 * more.
 *
 * Cloudflare scopes it to the whole account (no grant reaches a namespace
 * that doesn't exist yet), so the token can change any namespace on it,
 * and its keys. To only read namespaces, use `ReadStorageMetadata`.
 *
 * ### Make a namespace at runtime
 * **Example:** Create and delete a namespace from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const kv = yield* Cloudflare.KV.WriteStorage();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const ns = yield* kv.createNamespace("tenant-acme");
 *       return HttpServerResponse.text(ns.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.KV.WriteStorageHttp));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "KV_TOKEN" });
 * const kv = yield* Cloudflare.KV.WriteStorage({ token });
 * ```
 *
 * @binding
 * @product KV
 * @category Storage
 */
export interface WriteStorage extends Binding.Service<
  WriteStorage,
  "Cloudflare.KV.WriteStorage",
  (options?: KVStorageTokenOptions) => Effect.Effect<WriteStorageClient>
> {}

export const WriteStorage = Binding.Service<WriteStorage>("Cloudflare.KV.WriteStorage");

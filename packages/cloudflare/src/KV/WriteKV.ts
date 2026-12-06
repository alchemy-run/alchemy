import type * as kv from "@distilled.cloud/cloudflare/kv";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { KVNamespaceInfo, KVTokenOptions, ReadKVMetadataClient } from "./ReadKVMetadata.ts";

/** Options for {@link WriteKVClient.createNamespace}. */
export interface CreateNamespaceOptions {
  /** Where the namespace's data may live; set only at creation. */
  jurisdiction?: "eu" | "fedramp";
}

/**
 * The account-level KV operations `Workers KV Storage Write` allows, with
 * {@link ReadKVMetadataClient}'s reads.
 */
export interface WriteKVClient extends ReadKVMetadataClient {
  /** Make a namespace. A title already taken fails with `NamespaceTitleAlreadyExists`. */
  createNamespace(
    title: string,
    options?: CreateNamespaceOptions,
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
 * that doesn't exist yet), so the token can change any namespace on it.
 *
 * ### Make a namespace at runtime
 * **Example:** Create and delete a namespace from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const kv = yield* Cloudflare.KV.WriteKV();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const ns = yield* kv.createNamespace("tenant-acme");
 *       return HttpServerResponse.text(ns.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.KV.WriteKVHttp));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "KV_TOKEN" });
 * const kv = yield* Cloudflare.KV.WriteKV({ token });
 * ```
 *
 * @binding
 * @product KV
 * @category Storage
 */
export interface WriteKV extends Binding.Service<
  WriteKV,
  "Cloudflare.KV.WriteKV",
  (options?: KVTokenOptions) => Effect.Effect<WriteKVClient>
> {}

export const WriteKV = Binding.Service<WriteKV>("Cloudflare.KV.WriteKV");

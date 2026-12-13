import type * as kv from "@distilled.cloud/cloudflare/kv";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** A KV namespace on the account, as the KV API lists it. */
export interface KVNamespaceInfo {
  /** The namespace's id. A script binds it by this. */
  id: string;
  /** The namespace's title. */
  title: string;
}

/** Options shared by the account-level KV bindings. */
export interface KVStorageTokenOptions {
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

export interface ReadStorageMetadataClient {
  /** Read a namespace by id; `undefined` when the account has none with that id. */
  getNamespace(
    namespaceId: string,
  ): Effect.Effect<KVNamespaceInfo | undefined, kv.GetNamespaceError | SecretError, RuntimeContext>;
  /** List the account's namespaces, every page. */
  listNamespaces(): Effect.Effect<
    KVNamespaceInfo[],
    kv.ListNamespacesError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's KV namespaces (ids and titles) at runtime, never their
 * keys or values. Grants the `Workers KV Storage Metadata Read` permission
 * group on the account and nothing more.
 *
 * ### Find a namespace by title
 * **Example:** List the account's namespaces from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const kv = yield* Cloudflare.KV.ReadStorageMetadata();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const all = yield* kv.listNamespaces();
 *       return yield* HttpServerResponse.json(all.filter((ns) => ns.title.startsWith("tenant-")));
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.KV.ReadStorageMetadataHttp));
 * ```
 *
 * @binding
 * @product KV
 * @category Storage
 */
export interface ReadStorageMetadata extends Binding.Service<
  ReadStorageMetadata,
  "Cloudflare.KV.ReadStorageMetadata",
  (options?: KVStorageTokenOptions) => Effect.Effect<ReadStorageMetadataClient>
> {}

export const ReadStorageMetadata = Binding.Service<ReadStorageMetadata>(
  "Cloudflare.KV.ReadStorageMetadata",
);

import type * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { Bucket } from "./Bucket.ts";

/** An R2 bucket on the account, as the R2 API lists it. */
export interface R2BucketInfo {
  /** The bucket's name. A script binds it by this. */
  name: string;
  /** The jurisdiction the bucket lives in. */
  jurisdiction: Bucket.Jurisdiction;
  /** When the bucket was made, as an ISO 8601 timestamp. */
  createdOn: string;
}

/** Where a bucket lives: R2 addresses a bucket by its name and jurisdiction. */
export interface R2JurisdictionOptions {
  /** @default "default" */
  jurisdiction?: Bucket.Jurisdiction;
}

/** Options shared by the account-level R2 bindings. */
export interface WorkersR2StorageTokenOptions {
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

/** The account-level R2 bucket reads `Workers R2 Storage Read` allows. */
export interface ReadWorkersR2StorageClient {
  /** Read a bucket by name; `undefined` when the jurisdiction has none with that name. */
  getBucket(
    name: string,
    options?: R2JurisdictionOptions,
  ): Effect.Effect<R2BucketInfo | undefined, r2.GetBucketError | SecretError, RuntimeContext>;
  /**
   * List a jurisdiction's buckets, every page. `nameContains` keeps those
   * whose name contains it, as the R2 API filters.
   */
  listBuckets(
    options?: R2JurisdictionOptions & { nameContains?: string },
  ): Effect.Effect<R2BucketInfo[], r2.ListBucketsError | SecretError, RuntimeContext>;
}

/**
 * Read the account's R2 buckets (names, jurisdictions, creation times) at
 * runtime. Grants the `Workers R2 Storage Read` permission group on the
 * account and nothing more.
 *
 * Cloudflare scopes the group to the whole account, and it also lets the
 * token read and list every bucket's objects through the S3 API.
 *
 * ### Find a bucket by name
 * **Example:** List the account's buckets from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const r2 = yield* Cloudflare.R2.ReadWorkersR2Storage();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const buckets = yield* r2.listBuckets({ nameContains: "tenant-" });
 *       return yield* HttpServerResponse.json(buckets);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.R2.ReadWorkersR2StorageHttp));
 * ```
 *
 * @binding
 * @product R2
 * @category Storage
 */
export interface ReadWorkersR2Storage extends Binding.Service<
  ReadWorkersR2Storage,
  "Cloudflare.R2.ReadWorkersR2Storage",
  (options?: WorkersR2StorageTokenOptions) => Effect.Effect<ReadWorkersR2StorageClient>
> {}

export const ReadWorkersR2Storage = Binding.Service<ReadWorkersR2Storage>(
  "Cloudflare.R2.ReadWorkersR2Storage",
);

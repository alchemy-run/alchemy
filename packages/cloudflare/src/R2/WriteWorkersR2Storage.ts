import type * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Bucket } from "./Bucket.ts";
import type {
  R2BucketInfo,
  R2JurisdictionOptions,
  WorkersR2StorageTokenOptions,
  ReadWorkersR2StorageClient,
} from "./ReadWorkersR2Storage.ts";

/** Options for {@link WriteWorkersR2StorageClient.createBucket}. */
export interface CreateR2BucketOptions extends R2JurisdictionOptions {
  /** Where to place the bucket's data, within its jurisdiction. */
  locationHint?: Bucket.Location;
}

/** The account-level R2 bucket operations `Workers R2 Storage Write` allows. */
export interface WriteWorkersR2StorageClient extends ReadWorkersR2StorageClient {
  /** Make a bucket. A name already taken fails with `BucketAlreadyExists`. */
  createBucket(
    name: string,
    options?: CreateR2BucketOptions,
  ): Effect.Effect<R2BucketInfo, r2.CreateBucketError | SecretError, RuntimeContext>;
  /**
   * Delete a bucket. R2 refuses to delete a bucket that still holds objects
   * (`BucketNotEmpty`), in-progress multipart uploads, or event notification
   * rules. Deleting a missing bucket succeeds.
   */
  deleteBucket(
    name: string,
    options?: R2JurisdictionOptions,
  ): Effect.Effect<void, r2.DeleteBucketError | SecretError, RuntimeContext>;
}

/**
 * Make, read and delete the account's R2 buckets at runtime. Grants the
 * `Workers R2 Storage Write` permission group on the account and nothing
 * more.
 *
 * Cloudflare scopes the group to the whole account (no grant reaches a
 * bucket that doesn't exist yet), so the token can change any bucket on it,
 * and its objects. To only read buckets, use `ReadWorkersR2Storage`.
 *
 * ### Make a bucket at runtime
 * **Example:** Create and delete a bucket from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const r2 = yield* Cloudflare.R2.WriteWorkersR2Storage();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const bucket = yield* r2.createBucket("tenant-acme", { jurisdiction: "eu" });
 *       return HttpServerResponse.text(bucket.name);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.R2.WriteWorkersR2StorageHttp));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "R2_TOKEN" });
 * const r2 = yield* Cloudflare.R2.WriteWorkersR2Storage({ token });
 * ```
 *
 * @binding
 * @product R2
 * @category Storage
 */
export interface WriteWorkersR2Storage extends Binding.Service<
  WriteWorkersR2Storage,
  "Cloudflare.R2.WriteWorkersR2Storage",
  (options?: WorkersR2StorageTokenOptions) => Effect.Effect<WriteWorkersR2StorageClient>
> {}

export const WriteWorkersR2Storage = Binding.Service<WriteWorkersR2Storage>(
  "Cloudflare.R2.WriteWorkersR2Storage",
);

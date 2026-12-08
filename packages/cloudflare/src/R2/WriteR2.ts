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

/** Options for {@link WriteR2Client.createBucket}. */
export interface CreateR2BucketOptions extends R2JurisdictionOptions {
  /** Where to place the bucket's data, within its jurisdiction. */
  locationHint?: Bucket.Location;
}

/** Options for {@link WriteR2}. */
export interface R2TokenOptions {
  /**
   * A Secrets Store secret holding an API token granted
   * `Workers R2 Storage Write` on the account. Bind one made outside the
   * stack with `Cloudflare.SecretsStore.Secret.lookup`: its value never
   * leaves Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

/** The account-level R2 bucket operations `Workers R2 Storage Write` allows. */
export interface WriteR2Client {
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
 * Make, read and delete the account's R2 buckets at runtime. Grants the
 * `Workers R2 Storage Write` permission group on the account and nothing
 * more.
 *
 * Cloudflare scopes it to the whole account (no grant reaches a bucket that
 * doesn't exist yet), so the token can change any bucket on it, and its
 * objects. There is no read-only twin: R2 has no permission group that reads
 * buckets without reading their objects.
 *
 * ### Make a bucket at runtime
 * **Example:** Create and delete a bucket from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const r2 = yield* Cloudflare.R2.WriteR2();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const bucket = yield* r2.createBucket("tenant-acme", { jurisdiction: "eu" });
 *       return HttpServerResponse.text(bucket.name);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.R2.WriteR2Http));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "R2_TOKEN" });
 * const r2 = yield* Cloudflare.R2.WriteR2({ token });
 * ```
 *
 * @binding
 * @product R2
 * @category Storage
 */
export interface WriteR2 extends Binding.Service<
  WriteR2,
  "Cloudflare.R2.WriteR2",
  (options?: R2TokenOptions) => Effect.Effect<WriteR2Client>
> {}

export const WriteR2 = Binding.Service<WriteR2>("Cloudflare.R2.WriteR2");

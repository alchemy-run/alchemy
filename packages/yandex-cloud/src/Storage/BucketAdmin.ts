import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BucketClient, RoleOperations } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

/** The client {@link BucketAdmin} returns: the S3 operations `storage.admin` allows. */
export type BucketAdminClient = BucketClient<RoleOperations["admin"][number]>;

/**
 * The `storage.admin` role on one Object Storage bucket. Everything the other roles do, plus ACLs, the access policy and versioning.
 *
 * Binding it to a Cloud Function assigns `storage.admin` on this bucket only to
 * the function's service account; the client's operations run with the
 * function's IAM token. Provide the implementation with
 * `Effect.provide(YandexCloud.Storage.BucketAdminHttp)`.
 *
 * @see https://yandex.cloud/docs/storage/security/
 *
 * ### Turn on versioning
 * **Example:** Turn on versioning from a function
 * ```typescript
 * // init
 * const bucket = yield* YandexCloud.Storage.BucketAdmin(Uploads);
 *
 * // runtime
 * yield* bucket.putBucketVersioning({
 *   VersioningConfiguration: { Status: "Enabled" },
 * });
 * ```
 *
 * @binding
 */
export interface BucketAdmin extends Binding.Service<
  BucketAdmin,
  "YandexCloud.Storage.BucketAdmin",
  (bucket: Bucket) => Effect.Effect<BucketAdminClient>
> {}

export const BucketAdmin = Binding.Service<BucketAdmin>("YandexCloud.Storage.BucketAdmin");

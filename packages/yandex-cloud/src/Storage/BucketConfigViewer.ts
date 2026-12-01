import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BucketClient, RoleOperations } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

/** The client {@link BucketConfigViewer} returns: the S3 operations `storage.configViewer` allows. */
export type BucketConfigViewerClient = BucketClient<RoleOperations["configViewer"][number]>;

/**
 * The `storage.configViewer` role on one Object Storage bucket. Read the bucket's settings, policy and ACLs, never its objects.
 *
 * Binding it to a Cloud Function assigns `storage.configViewer` on this bucket only to
 * the function's service account; the client's operations run with the
 * function's IAM token. Provide the implementation with
 * `Effect.provide(YandexCloud.Storage.BucketConfigViewerHttp)`.
 *
 * @see https://yandex.cloud/docs/storage/security/
 *
 * ### Read the bucket's CORS rules
 * **Example:** Read the bucket's CORS rules from a function
 * ```typescript
 * // init
 * const bucket = yield* YandexCloud.Storage.BucketConfigViewer(Uploads);
 *
 * // runtime
 * const cors = yield* bucket.getBucketCors({});
 * ```
 *
 * @binding
 */
export interface BucketConfigViewer extends Binding.Service<
  BucketConfigViewer,
  "YandexCloud.Storage.BucketConfigViewer",
  (bucket: Bucket) => Effect.Effect<BucketConfigViewerClient>
> {}

export const BucketConfigViewer = Binding.Service<BucketConfigViewer>(
  "YandexCloud.Storage.BucketConfigViewer",
);

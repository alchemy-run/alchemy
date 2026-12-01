import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BucketClient, RoleOperations } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

/** The client {@link BucketViewer} returns: the S3 operations `storage.viewer` allows. */
export type BucketViewerClient = BucketClient<RoleOperations["viewer"][number]>;

/**
 * The `storage.viewer` role on one Object Storage bucket. Read objects and bucket settings, and list the bucket.
 *
 * Binding it to a Cloud Function assigns `storage.viewer` on this bucket only to
 * the function's service account; the client's operations run with the
 * function's IAM token. Provide the implementation with
 * `Effect.provide(YandexCloud.Storage.BucketViewerHttp)`.
 *
 * @see https://yandex.cloud/docs/storage/security/
 *
 * ### Read an object
 * **Example:** Read an object from a function
 * ```typescript
 * // init
 * const bucket = yield* YandexCloud.Storage.BucketViewer(Uploads);
 *
 * // runtime
 * const object = yield* bucket.getObject({ Key: "hello.txt" });
 * ```
 *
 * @binding
 */
export interface BucketViewer extends Binding.Service<
  BucketViewer,
  "YandexCloud.Storage.BucketViewer",
  (bucket: Bucket) => Effect.Effect<BucketViewerClient>
> {}

export const BucketViewer = Binding.Service<BucketViewer>("YandexCloud.Storage.BucketViewer");

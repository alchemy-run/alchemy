import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BucketClient, RoleOperations } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

/** The client {@link BucketUploader} returns: the S3 operations `storage.uploader` allows. */
export type BucketUploaderClient = BucketClient<RoleOperations["uploader"][number]>;

/**
 * The `storage.uploader` role on one Object Storage bucket. Everything `BucketViewer` does, plus upload and overwrite objects. It can't delete objects.
 *
 * Binding it to a Cloud Function assigns `storage.uploader` on this bucket only to
 * the function's service account; the client's operations run with the
 * function's IAM token. Provide the implementation with
 * `Effect.provide(YandexCloud.Storage.BucketUploaderHttp)`.
 *
 * @see https://yandex.cloud/docs/storage/security/
 *
 * ### Upload an object
 * **Example:** Upload an object from a function
 * ```typescript
 * // init
 * const bucket = yield* YandexCloud.Storage.BucketUploader(Uploads);
 *
 * // runtime
 * yield* bucket.putObject({ Key: "hello.txt", Body: "hello" });
 * ```
 *
 * @binding
 */
export interface BucketUploader extends Binding.Service<
  BucketUploader,
  "YandexCloud.Storage.BucketUploader",
  (bucket: Bucket) => Effect.Effect<BucketUploaderClient>
> {}

export const BucketUploader = Binding.Service<BucketUploader>("YandexCloud.Storage.BucketUploader");

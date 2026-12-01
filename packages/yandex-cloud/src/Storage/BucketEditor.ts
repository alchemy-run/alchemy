import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BucketClient, RoleOperations } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

/** The client {@link BucketEditor} returns: the S3 operations `storage.editor` allows. */
export type BucketEditorClient = BucketClient<RoleOperations["editor"][number]>;

/**
 * The `storage.editor` role on one Object Storage bucket. Everything `BucketUploader` does, plus delete and copy objects and change the bucket's settings (CORS, lifecycle, website, encryption, tags).
 *
 * Binding it to a Cloud Function assigns `storage.editor` on this bucket only to
 * the function's service account; the client's operations run with the
 * function's IAM token. Provide the implementation with
 * `Effect.provide(YandexCloud.Storage.BucketEditorHttp)`.
 *
 * @see https://yandex.cloud/docs/storage/security/
 *
 * ### Delete an object
 * **Example:** Delete an object from a function
 * ```typescript
 * // init
 * const bucket = yield* YandexCloud.Storage.BucketEditor(Uploads);
 *
 * // runtime
 * yield* bucket.deleteObject({ Key: "hello.txt" });
 * ```
 *
 * @binding
 */
export interface BucketEditor extends Binding.Service<
  BucketEditor,
  "YandexCloud.Storage.BucketEditor",
  (bucket: Bucket) => Effect.Effect<BucketEditorClient>
> {}

export const BucketEditor = Binding.Service<BucketEditor>("YandexCloud.Storage.BucketEditor");

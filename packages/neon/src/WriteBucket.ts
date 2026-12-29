import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { RuntimeStorageMethods, StorageBindingOptions } from "./StorageBinding.ts";

export interface WriteBucketClient extends RuntimeStorageMethods<
  | "put"
  | "delete"
  | "deleteMany"
  | "createMultipartUpload"
  | "uploadPart"
  | "completeMultipartUpload"
  | "abortMultipartUpload"
  | "listMultipartUploads"
  | "listParts"
  | "presignPut"
> {}

/**
 * Mutate a bucket. Managed clients request storage:read and storage:write because
 * the current S3 service requires explicit read scope, despite the documented
 * write-implies-read contract. Credentials reach descendant branches.
 *
 * ### Upload Objects
 * **Example:** Raw bytes without manual credential handling
 * ```typescript
 * const files = yield* Neon.WriteBucket(uploads);
 * yield* files.put("message.txt", "hello", { ContentType: "text/plain" });
 * ```
 *
 * ### Presign Uploads
 * `presignPut` takes S3's `PutObject` fields besides the key, plus
 * `expiresIn`, and signs each one. It returns the request the browser
 * sends: `headers` holds the signed headers it must send as they are.
 *
 * **Example:** Pin the type and size, and refuse to overwrite
 * ```typescript
 * const upload = yield* files.presignPut("uploads/avatar.png", {
 *   ContentType: "image/png",
 *   ContentLength: size,
 *   IfNoneMatch: "*",
 *   expiresIn: 120,
 * });
 * // fetch(upload.url, { method: upload.method, headers: upload.headers, body })
 * ```
 *
 * @binding
 * @product Bucket
 */
export interface WriteBucket extends Binding.Service<
  WriteBucket,
  "Neon.WriteBucket",
  (bucket: Bucket, options?: StorageBindingOptions) => Effect.Effect<WriteBucketClient>
> {}
export const WriteBucket = Binding.Service<WriteBucket>("Neon.WriteBucket");

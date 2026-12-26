import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { SignedObjectRequest, SignGetObjectUrlError } from "./SignGetObjectUrl.ts";

export interface SignPutObjectUrlRequest {
  /** Object name (key) to mint a signed upload URL for. */
  object: string;
  /**
   * Seconds the URL stays valid (at most 604800, seven days).
   * @default 900
   */
  expiresIn?: number;
  /** `Content-Type` the uploader must send. */
  contentType?: string;
  /**
   * Size in bytes the uploader must send; Cloud Storage refuses any other
   * size.
   */
  contentLength?: number;
  /**
   * Only upload when the live object has this generation. `"0"` uploads
   * only when no live object exists, so the URL never overwrites.
   */
  ifGenerationMatch?: string;
  /** Custom metadata (`x-goog-meta-*`) stored with the object. */
  metadata?: Record<string, string>;
}

/**
 * Mint V4 signed upload (PUT) URLs for objects in a Cloud Storage
 * {@link Bucket}, so a browser can upload an object without Google
 * credentials and without routing the body through the service.
 *
 * Every field of the request is signed as a header, and the result's
 * `headers` holds them: the uploader must send them as they are, or Cloud
 * Storage refuses the upload. The URL is signed with the host's own runtime
 * service account through the IAM Credentials `signBlob` API (no key file).
 * The binding grants the host `roles/storage.objectUser` on the bucket (a
 * signed URL carries the signer's permissions; overwriting needs delete,
 * which `objectCreator` lacks) and `roles/iam.serviceAccountTokenCreator` on
 * its own service account only.
 *
 * ### Signing Upload URLs
 * **Example:** Pin the type and size, and refuse to overwrite
 * ```typescript
 * const signPutObjectUrl = yield* GCP.Storage.SignPutObjectUrl(bucket);
 * const upload = yield* signPutObjectUrl({
 *   object: "uploads/avatar.png",
 *   contentType: "image/png",
 *   contentLength: size, // the size the client declared, checked against your limit
 *   ifGenerationMatch: "0", // fails if the object already exists
 *   expiresIn: 300,
 * });
 * // the browser sends: fetch(upload.url, { method: upload.method, headers: upload.headers, body })
 * // …provided with Effect.provide(GCP.Storage.SignPutObjectUrlHttp)
 * ```
 *
 * @binding
 * @category Storage
 */
export interface SignPutObjectUrl extends Binding.Service<
  SignPutObjectUrl,
  "GCP.Storage.SignPutObjectUrl",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request: SignPutObjectUrlRequest,
    ) => Effect.Effect<SignedObjectRequest, SignGetObjectUrlError, RuntimeContext>
  >
> {}

export const SignPutObjectUrl = Binding.Service<SignPutObjectUrl>("GCP.Storage.SignPutObjectUrl");

import type * as Presign from "@distilled.cloud/aws/Presign";
import type * as S3 from "@distilled.cloud/aws/s3";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Config from "effect/Config";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { RailwayS3CredentialsMissing } from "./BucketBinding.ts";

export interface PresignPutObjectRequest extends Presign.PresignInput<
  Omit<S3.PutObjectRequest, "Bucket">
> {}

/**
 * Mint presigned upload (PUT) URLs for objects in a Railway bucket {@link
 * Bucket}, so a browser can transfer the object without credentials and
 * without routing the body through the host.
 *
 * Takes the same input as `Railway.PutObject`, without `Bucket` and `Body`.
 * Every field is signed: `x-amz-*` fields (`Metadata`, ...) go into the URL,
 * the others (`ContentType`, `ContentLength`, `IfNoneMatch`, checksums, ...)
 * come back in `headers`, which the uploader must send as they are or the
 * upload is rejected.
 *
 * Presigning is a local SigV4 computation; no request is made. The URL is
 * signed with the bucket's S3 credentials, so it can do what they can on the
 * bucket.
 *
 * ### Presigning Upload URLs
 * **Example:** Pin the type and size, and refuse to overwrite
 * ```typescript
 * const presignPutObject = yield* Railway.PresignPutObject(bucket);
 * const upload = yield* presignPutObject({
 *   Key: "uploads/avatar.png",
 *   ContentType: "image/png",
 *   ContentLength: size, // the size the client declared, checked against your limit
 *   IfNoneMatch: "*", // fails if the key already exists
 *   expiresIn: 300,
 * });
 * // the browser sends: fetch(upload.url, { method: upload.method, headers: upload.headers, body })
 * ```
 *
 * @binding
 * @product Bucket
 */
export interface PresignPutObject extends Binding.Service<
  PresignPutObject,
  "Railway.PresignPutObject",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request: PresignPutObjectRequest,
    ) => Effect.Effect<
      Presign.PresignedRequest,
      Presign.PresignRequestError | Config.ConfigError | RailwayS3CredentialsMissing,
      RuntimeContext
    >
  >
> {}

export const PresignPutObject = Binding.Service<PresignPutObject>("Railway.PresignPutObject");

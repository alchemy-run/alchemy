import type * as S3 from "@distilled.cloud/s3";
import type * as Presign from "@distilled.cloud/s3/Presign";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { SpacesBindingNotConfigured } from "./BucketBinding.ts";

export interface PresignPutObjectRequest extends Presign.PresignInput<
  Omit<S3.PutObjectRequest, "Bucket">
> {}

/**
 * Mint presigned upload (PUT) URLs for objects in a Spaces {@link Bucket},
 * so a browser can transfer the object without credentials and without
 * routing the body through the host.
 *
 * Takes the same input as `DigitalOcean.Spaces.PutObject`, without `Bucket`
 * and `Body`. Every field is signed: `x-amz-*` fields (`Metadata`, ...) go
 * into the URL, the others (`ContentType`, `ContentLength`, `IfNoneMatch`,
 * checksums, ...) come back in `headers`, which the uploader must send as
 * they are or the upload is rejected.
 *
 * Presigning is a local SigV4 computation; no request is made. Binding it
 * grants the host a Spaces key with `readwrite` access to the one bucket,
 * and the URL is signed with that key.
 *
 * ### Presigning Upload URLs
 * **Example:** Pin the type and size, and refuse to overwrite
 * ```typescript
 * const presignPutObject = yield* DigitalOcean.Spaces.PresignPutObject(uploads);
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
 * @product Spaces
 */
export interface PresignPutObject extends Binding.Service<
  PresignPutObject,
  "DigitalOcean.Spaces.PresignPutObject",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request: PresignPutObjectRequest,
    ) => Effect.Effect<
      Presign.PresignedRequest,
      Presign.PresignRequestError | SpacesBindingNotConfigured,
      RuntimeContext
    >
  >
> {}

export const PresignPutObject = Binding.Service<PresignPutObject>(
  "DigitalOcean.Spaces.PresignPutObject",
);

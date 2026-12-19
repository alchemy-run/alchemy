import type * as S3 from "@distilled.cloud/s3";
import type * as Presign from "@distilled.cloud/s3/Presign";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { SpacesBindingNotConfigured } from "./BucketBinding.ts";

export interface PresignGetObjectRequest extends Presign.PresignInput<
  Omit<S3.GetObjectRequest, "Bucket">
> {}

/**
 * Mint presigned download (GET) URLs for objects in a Spaces {@link Bucket},
 * so a browser can transfer the object without credentials and without
 * routing the body through the host.
 *
 * Takes the same input as `DigitalOcean.Spaces.GetObject`, without `Bucket`.
 * Every field is signed: query fields (`VersionId`, the `Response*`
 * overrides) go into the URL, header fields (`Range`, `IfMatch`, ...) come
 * back in `headers`, which the downloader must send as they are.
 *
 * Presigning is a local SigV4 computation; no request is made. Binding it
 * grants the host a Spaces key with `read` access to the one bucket, and the
 * URL is signed with that key.
 *
 * ### Presigning Download URLs
 * **Example:** Mint a presigned GET URL
 * ```typescript
 * const presignGetObject = yield* DigitalOcean.Spaces.PresignGetObject(uploads);
 * const { url } = yield* presignGetObject({ Key: "reports/2026.pdf", expiresIn: 3600 });
 * // hand `url` to a browser — it downloads the object without credentials
 * ```
 *
 * **Example:** Serve the download as an attachment
 * ```typescript
 * const { url } = yield* presignGetObject({
 *   Key: "reports/2026.pdf",
 *   ResponseContentDisposition: 'attachment; filename="report.pdf"',
 * });
 * ```
 *
 * @binding
 * @product Spaces
 */
export interface PresignGetObject extends Binding.Service<
  PresignGetObject,
  "DigitalOcean.Spaces.PresignGetObject",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request: PresignGetObjectRequest,
    ) => Effect.Effect<
      Presign.PresignedRequest,
      Presign.PresignRequestError | SpacesBindingNotConfigured,
      RuntimeContext
    >
  >
> {}

export const PresignGetObject = Binding.Service<PresignGetObject>(
  "DigitalOcean.Spaces.PresignGetObject",
);

import type * as Presign from "@distilled.cloud/aws/Presign";
import type * as S3 from "@distilled.cloud/aws/s3";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Config from "effect/Config";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { RailwayS3CredentialsMissing } from "./BucketBinding.ts";

export interface PresignGetObjectRequest extends Presign.PresignInput<
  Omit<S3.GetObjectRequest, "Bucket">
> {}

/**
 * Mint presigned download (GET) URLs for objects in a Railway bucket {@link
 * Bucket}, so a browser can transfer the object without credentials and
 * without routing the body through the host.
 *
 * Takes the same input as `Railway.GetObject`, without `Bucket`. Every field
 * is signed: query fields (`VersionId`, the `Response*` overrides) go into
 * the URL, header fields (`Range`, `IfMatch`, ...) come back in `headers`,
 * which the downloader must send as they are.
 *
 * Presigning is a local SigV4 computation; no request is made. The URL is
 * signed with the bucket's S3 credentials, so it can do what they can on the
 * bucket.
 *
 * ### Presigning Download URLs
 * **Example:** Mint a presigned GET URL
 * ```typescript
 * const presignGetObject = yield* Railway.PresignGetObject(bucket);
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
 * @product Bucket
 */
export interface PresignGetObject extends Binding.Service<
  PresignGetObject,
  "Railway.PresignGetObject",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request: PresignGetObjectRequest,
    ) => Effect.Effect<
      Presign.PresignedRequest,
      Presign.PresignRequestError | Config.ConfigError | RailwayS3CredentialsMissing,
      RuntimeContext
    >
  >
> {}

export const PresignGetObject = Binding.Service<PresignGetObject>("Railway.PresignGetObject");

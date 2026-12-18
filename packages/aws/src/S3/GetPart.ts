import * as S3 from "@distilled.cloud/aws/s3";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

export interface GetPartRequest extends Omit<S3.GetPartRequest, "Bucket"> {}

/**
 * Runtime binding for `s3:GetPart`.
 *
 * Reads one part of a multipart upload by its `UploadId` and `PartNumber`,
 * while the upload is still in progress or after it completed. The bucket
 * name is injected automatically, and `s3:GetObject`, `s3:GetObjectVersion`
 * and `s3:GetIncompleteUpload` are granted on the bucket's objects, with
 * `s3:ListBucket` on the bucket so a missing part or upload is a typed
 * `NoSuchPart` / `NoSuchUpload` rather than an access error. Provide the
 * implementation with `Effect.provide(AWS.S3.GetPartHttp)`.
 *
 * S3 serves parts only for uploads started after November 29, 2026, and not
 * for uploads completed with non-consecutive part numbers or objects in the
 * Glacier Flexible Retrieval, Glacier Deep Archive or Intelligent-Tiering
 * storage classes (`InvalidObjectState`).
 * ### Multipart Uploads
 * **Example:** Read an Uploaded Part
 * ```typescript
 * // init — bind the operation to the bucket
 * const getPart = yield* AWS.S3.GetPart(bucket);
 *
 * // runtime — the Body is a Stream; decode it to a string
 * const part = yield* getPart({ Key: "backups/archive.tar", UploadId, PartNumber: 2 });
 * const text = yield* Stream.mkString(Stream.decodeText(part.Body!));
 * const pending = part.MultipartUploadStatus === "IN_PROGRESS";
 * ```
 *
 * **Example:** Read a Byte Range of a Part
 * ```typescript
 * const head = yield* getPart({
 *   Key: "backups/archive.tar",
 *   UploadId,
 *   PartNumber: 1,
 *   Range: "bytes=0-1023",
 * });
 * ```
 *
 * **Example:** Treat a Missing Part as Absence
 * ```typescript
 * const part = yield* getPart({ Key, UploadId, PartNumber: 3 }).pipe(
 *   Effect.catchTag(["NoSuchPart", "NoSuchUpload"], () => Effect.succeed(undefined)),
 * );
 * ```
 *
 * @binding
 */
export interface GetPart extends Binding.Service<
  GetPart,
  "AWS.S3.GetPart",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (request: GetPartRequest) => Effect.Effect<S3.GetPartOutput, S3.GetPartError, RuntimeContext>
  >
> {}

export const GetPart = Binding.Service<GetPart>("AWS.S3.GetPart");

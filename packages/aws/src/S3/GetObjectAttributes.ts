import * as S3 from "@distilled.cloud/aws/s3";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeBucketHttpBinding } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

export interface GetObjectAttributesRequest extends Omit<S3.GetObjectAttributesRequest, "Bucket"> {}

/**
 * Runtime binding for `s3:GetObjectAttributes`.
 *
 * Bind this operation to a bucket to get a callable that reads object
 * metadata (size, ETag, checksum, storage class, object parts) without
 * fetching the body — the bucket name is injected automatically and the
 * object-read attribute actions are granted on the bucket's objects. Provide
 * the implementation with `Effect.provide(AWS.S3.GetObjectAttributesHttp)`.
 * ### Reading Objects
 * **Example:** Read Object Size and ETag
 * ```typescript
 * const getObjectAttributes = yield* AWS.S3.GetObjectAttributes(bucket);
 *
 * const attrs = yield* getObjectAttributes({
 *   Key: "reports/q3.csv",
 *   ObjectAttributes: ["ObjectSize", "ETag", "StorageClass"],
 * });
 * ```
 *
 * @binding
 */
export interface GetObjectAttributes extends Binding.Service<
  GetObjectAttributes,
  "AWS.S3.GetObjectAttributes",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request: GetObjectAttributesRequest,
    ) => Effect.Effect<S3.GetObjectAttributesOutput, S3.GetObjectAttributesError, RuntimeContext>
  >
> {}
export const GetObjectAttributes = Binding.Service<GetObjectAttributes>(
  "AWS.S3.GetObjectAttributes",
);

export const GetObjectAttributesHttp = Layer.effect(
  GetObjectAttributes,
  makeBucketHttpBinding({
    tag: "AWS.S3.GetObjectAttributes",
    operation: S3.getObjectAttributes,
    actions: [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:GetObjectAttributes",
      "s3:GetObjectVersionAttributes",
    ],
    listBucket: true,
  }),
);

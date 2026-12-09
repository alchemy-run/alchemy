import * as S3 from "@distilled.cloud/aws/s3";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeBucketHttpBinding } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

export interface ListObjectVersionsRequest extends Omit<S3.ListObjectVersionsRequest, "Bucket"> {}

/**
 * Runtime binding for `s3:ListBucketVersions`.
 *
 * Bind this operation to a bucket to get a callable that lists object
 * versions and delete markers — the bucket name is injected automatically and
 * `s3:ListBucketVersions` is granted on the bucket. Provide the
 * implementation with `Effect.provide(AWS.S3.ListObjectVersionsHttp)`.
 * ### Listing Objects
 * **Example:** List Versions Under a Prefix
 * ```typescript
 * const listObjectVersions = yield* AWS.S3.ListObjectVersions(bucket);
 *
 * const result = yield* listObjectVersions({ Prefix: "reports/" });
 * const versions = result.Versions ?? [];
 * ```
 *
 * @binding
 */
export interface ListObjectVersions extends Binding.Service<
  ListObjectVersions,
  "AWS.S3.ListObjectVersions",
  (
    bucket: Bucket,
  ) => Effect.Effect<
    (
      request?: ListObjectVersionsRequest,
    ) => Effect.Effect<S3.ListObjectVersionsOutput, S3.ListObjectVersionsError, RuntimeContext>
  >
> {}
export const ListObjectVersions = Binding.Service<ListObjectVersions>("AWS.S3.ListObjectVersions");

export const ListObjectVersionsHttp = Layer.effect(
  ListObjectVersions,
  makeBucketHttpBinding({
    tag: "AWS.S3.ListObjectVersions",
    operation: S3.listObjectVersions,
    actions: ["s3:ListBucketVersions"],
    iamResources: "bucket",
  }),
);

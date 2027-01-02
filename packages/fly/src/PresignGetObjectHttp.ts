import * as S3 from "@distilled.cloud/s3";
import * as Presign from "@distilled.cloud/s3/Presign";
import * as Layer from "effect/Layer";
import { makeTigrisS3Binding } from "./BucketBinding.ts";
import { PresignGetObject } from "./PresignGetObject.ts";

/**
 * HTTP implementation of {@link PresignGetObject}: presigns distilled S3
 * `getObject` for the bucket's endpoint with the bucket's credentials.
 *
 * @layer
 * @product Bucket
 * @provides Fly.PresignGetObject
 */
export const PresignGetObjectHttp = Layer.effect(
  PresignGetObject,
  makeTigrisS3Binding({
    tag: "Fly.PresignGetObject",
    operation: Presign.presignOperation(S3.getObject),
  }),
);

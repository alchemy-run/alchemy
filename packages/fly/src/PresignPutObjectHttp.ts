import * as Presign from "@distilled.cloud/aws/Presign";
import * as S3 from "@distilled.cloud/aws/s3";
import * as Layer from "effect/Layer";
import { makeTigrisS3Binding } from "./BucketBinding.ts";
import { PresignPutObject } from "./PresignPutObject.ts";

/**
 * HTTP implementation of {@link PresignPutObject}: presigns distilled S3
 * `putObject` for the bucket's endpoint with the bucket's credentials.
 *
 * @layer
 * @product Bucket
 * @provides Fly.PresignPutObject
 */
export const PresignPutObjectHttp = Layer.effect(
  PresignPutObject,
  makeTigrisS3Binding({
    tag: "Fly.PresignPutObject",
    operation: Presign.presignOperation(S3.putObject),
  }),
);

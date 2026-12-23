import * as Presign from "@distilled.cloud/aws/Presign";
import * as S3 from "@distilled.cloud/aws/s3";
import * as Layer from "effect/Layer";
import { makeRailwayS3Binding } from "./BucketBinding.ts";
import { PresignGetObject } from "./PresignGetObject.ts";

/**
 * HTTP implementation of {@link PresignGetObject}: presigns distilled S3
 * `getObject` for the bucket's endpoint with the bucket's credentials.
 *
 * @layer
 * @product Bucket
 * @provides Railway.PresignGetObject
 */
export const PresignGetObjectHttp = Layer.effect(
  PresignGetObject,
  makeRailwayS3Binding({
    tag: "Railway.PresignGetObject",
    operation: Presign.presignOperation(S3.getObject),
  }),
);

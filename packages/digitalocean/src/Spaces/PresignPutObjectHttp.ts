import * as S3 from "@distilled.cloud/s3";
import * as Presign from "@distilled.cloud/s3/Presign";
import * as Layer from "effect/Layer";
import { makeSpacesBinding } from "./BucketBinding.ts";
import { PresignPutObject } from "./PresignPutObject.ts";

/**
 * HTTP implementation of {@link PresignPutObject}: presigns distilled S3
 * `putObject` for the bucket's endpoint with the bucket's credentials.
 *
 * @layer
 * @product Spaces
 * @provides DigitalOcean.Spaces.PresignPutObject
 */
export const PresignPutObjectHttp = Layer.effect(
  PresignPutObject,
  makeSpacesBinding({
    tag: "DigitalOcean.Spaces.PresignPutObject",
    access: "readwrite",
    operation: Presign.presignOperation(S3.putObject),
  }),
);

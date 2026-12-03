import * as S3 from "@distilled.cloud/aws/s3";
import * as Layer from "effect/Layer";
import { makeBucketHttpBinding } from "./BindingHttp.ts";
import { GetPart } from "./GetPart.ts";

export const GetPartHttp = Layer.effect(
  GetPart,
  makeBucketHttpBinding({
    tag: "AWS.S3.GetPart",
    operation: S3.getPart,
    // s3:GetIncompleteUpload is what admits a part of an upload still in progress
    actions: ["s3:GetObject", "s3:GetObjectVersion", "s3:GetIncompleteUpload"],
    // without it a part or upload that does not exist reads as AccessDenied
    listBucket: true,
  }),
);

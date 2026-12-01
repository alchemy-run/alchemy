import * as s3tables from "@distilled.cloud/aws/s3tables";
import * as Layer from "effect/Layer";
import { makeS3TablesTableArnHttpBinding } from "./BindingHttp.ts";
import { GetChannel } from "./GetChannel.ts";

export const GetChannelHttp = Layer.effect(
  GetChannel,
  makeS3TablesTableArnHttpBinding({
    tag: "AWS.S3Tables.GetChannel",
    operation: s3tables.getChannel,
    actions: ["s3tables:GetChannel"],
  }),
);

import * as s3tables from "@distilled.cloud/aws/s3tables";
import * as Layer from "effect/Layer";
import { makeS3TablesTableArnHttpBinding } from "./BindingHttp.ts";
import { PutRows } from "./PutRows.ts";

export const PutRowsHttp = Layer.effect(
  PutRows,
  makeS3TablesTableArnHttpBinding({
    tag: "AWS.S3Tables.PutRows",
    operation: s3tables.putRows,
    actions: [
      "s3tables:GetTableData",
      "s3tables:PutTableData",
      "s3tables:GetTableMetadataLocation",
      "s3tables:UpdateTableMetadataLocation",
    ],
  }),
);

import * as emr from "@distilled.cloud/aws/emr";
import * as Layer from "effect/Layer";
import { makeEmrAccountHttpBinding } from "./BindingHttp.ts";
import { GetSystemTablesConfiguration } from "./GetSystemTablesConfiguration.ts";

export const GetSystemTablesConfigurationHttp = Layer.effect(
  GetSystemTablesConfiguration,
  makeEmrAccountHttpBinding({
    tag: "AWS.EMR.GetSystemTablesConfiguration",
    operation: emr.getSystemTablesConfiguration,
    actions: ["elasticmapreduce:GetSystemTablesConfiguration"],
  }),
);

import * as emr from "@distilled.cloud/aws/emr";
import * as Layer from "effect/Layer";
import { makeEmrAccountHttpBinding } from "./BindingHttp.ts";
import { PutSystemTablesConfiguration } from "./PutSystemTablesConfiguration.ts";

export const PutSystemTablesConfigurationHttp = Layer.effect(
  PutSystemTablesConfiguration,
  makeEmrAccountHttpBinding({
    tag: "AWS.EMR.PutSystemTablesConfiguration",
    operation: emr.putSystemTablesConfiguration,
    actions: ["elasticmapreduce:PutSystemTablesConfiguration"],
  }),
);

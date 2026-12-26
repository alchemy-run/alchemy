import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Layer from "effect/Layer";
import { makeModelMonitorConfigHttpBinding } from "./BindingHttp.ts";
import { GetModelMonitorConfig } from "./GetModelMonitorConfig.ts";

export const GetModelMonitorConfigHttp = Layer.effect(
  GetModelMonitorConfig,
  makeModelMonitorConfigHttpBinding({
    tag: "AWS.SageMaker.GetModelMonitorConfig",
    operation: sagemaker.getModelMonitorConfig,
    actions: ["sagemaker:GetModelMonitorConfig"],
    prepare: (_: void, arn) => ({ ModelMonitorConfigNameOrArn: arn }),
  }),
);

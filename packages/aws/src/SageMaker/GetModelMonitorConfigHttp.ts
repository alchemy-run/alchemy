import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Layer from "effect/Layer";
import { makeModelMonitorConfigHttpBinding } from "./BindingHttp.ts";
import { GetModelMonitorConfig } from "./GetModelMonitorConfig.ts";

export const GetModelMonitorConfigHttp = Layer.effect(
  GetModelMonitorConfig,
  makeModelMonitorConfigHttpBinding({
    tag: "AWS.SageMaker.GetModelMonitorConfig",
    operation: preview.getModelMonitorConfig,
    actions: ["sagemaker:GetModelMonitorConfig"],
    prepare: (_: void, arn) => ({ ModelMonitorConfigNameOrArn: arn }),
  }),
);

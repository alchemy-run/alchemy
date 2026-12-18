import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Layer from "effect/Layer";
import { makeModelMonitorConfigHttpBinding } from "./BindingHttp.ts";
import {
  GetModelMonitorExecution,
  type GetModelMonitorExecutionRequest,
} from "./GetModelMonitorExecution.ts";

export const GetModelMonitorExecutionHttp = Layer.effect(
  GetModelMonitorExecution,
  makeModelMonitorConfigHttpBinding({
    tag: "AWS.SageMaker.GetModelMonitorExecution",
    operation: preview.getModelMonitorExecution,
    actions: ["sagemaker:GetModelMonitorExecution"],
    prepare: (request: GetModelMonitorExecutionRequest, arn) => ({
      ...request,
      ModelMonitorConfigNameOrArn: arn,
    }),
  }),
);

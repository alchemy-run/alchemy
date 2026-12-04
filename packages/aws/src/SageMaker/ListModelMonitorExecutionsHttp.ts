import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Layer from "effect/Layer";
import { makeModelMonitorConfigHttpBinding } from "./BindingHttp.ts";
import {
  ListModelMonitorExecutions,
  type ListModelMonitorExecutionsRequest,
} from "./ListModelMonitorExecutions.ts";

export const ListModelMonitorExecutionsHttp = Layer.effect(
  ListModelMonitorExecutions,
  makeModelMonitorConfigHttpBinding({
    tag: "AWS.SageMaker.ListModelMonitorExecutions",
    operation: preview.listModelMonitorExecutions,
    actions: ["sagemaker:ListModelMonitorExecutions"],
    prepare: (request: ListModelMonitorExecutionsRequest | undefined, arn) => ({
      ...request,
      ModelMonitorConfigNameOrArn: arn,
    }),
  }),
);

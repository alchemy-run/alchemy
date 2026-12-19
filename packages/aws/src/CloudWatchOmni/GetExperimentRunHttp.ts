import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import type { Experiment } from "./Experiment.ts";
import { GetExperimentRun } from "./GetExperimentRun.ts";

export const GetExperimentRunHttp = Layer.effect(
  GetExperimentRun,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.GetExperimentRun",
    operation: omni.getExperimentRun,
    actions: ["cloudwatch:GetExperimentRun"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

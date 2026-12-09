import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import { CompleteExperimentRun } from "./CompleteExperimentRun.ts";
import type { Experiment } from "./Experiment.ts";

export const CompleteExperimentRunHttp = Layer.effect(
  CompleteExperimentRun,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.CompleteExperimentRun",
    operation: omni.completeExperimentRun,
    actions: ["cloudwatch:CompleteExperimentRun"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

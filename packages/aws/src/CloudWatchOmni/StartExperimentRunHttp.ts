import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import type { Experiment } from "./Experiment.ts";
import { StartExperimentRun } from "./StartExperimentRun.ts";

export const StartExperimentRunHttp = Layer.effect(
  StartExperimentRun,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.StartExperimentRun",
    operation: omni.startExperimentRun,
    actions: ["cloudwatch:StartExperimentRun"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

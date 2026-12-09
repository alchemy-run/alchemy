import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import type { Experiment } from "./Experiment.ts";
import { StopExperimentRun } from "./StopExperimentRun.ts";

export const StopExperimentRunHttp = Layer.effect(
  StopExperimentRun,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.StopExperimentRun",
    operation: omni.stopExperimentRun,
    actions: ["cloudwatch:StopExperimentRun"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

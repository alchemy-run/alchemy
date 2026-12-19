import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import type { Experiment } from "./Experiment.ts";
import { ListExperimentRuns } from "./ListExperimentRuns.ts";

export const ListExperimentRunsHttp = Layer.effect(
  ListExperimentRuns,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.ListExperimentRuns",
    operation: omni.listExperimentRuns,
    actions: ["cloudwatch:ListExperimentRuns"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

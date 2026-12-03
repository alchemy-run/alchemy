import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import type { Experiment } from "./Experiment.ts";
import { PutExperimentRunResults } from "./PutExperimentRunResults.ts";

export const PutExperimentRunResultsHttp = Layer.effect(
  PutExperimentRunResults,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.PutExperimentRunResults",
    operation: omni.putExperimentRunResults,
    actions: ["cloudwatch:PutExperimentRunResults"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

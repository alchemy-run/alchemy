import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { experimentIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import type { Experiment } from "./Experiment.ts";
import { GetExperiment } from "./GetExperiment.ts";

export const GetExperimentHttp = Layer.effect(
  GetExperiment,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.GetExperiment",
    operation: omni.getExperiment,
    actions: ["cloudwatch:GetExperiment"],
    inject: experimentIdentifier,
    resources: (experiment: Experiment) => [experiment.experimentArn],
  }),
);

import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { sloIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import { GetOmniSlo } from "./GetOmniSlo.ts";
import type { Slo } from "./Slo.ts";

export const GetOmniSloHttp = Layer.effect(
  GetOmniSlo,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.GetOmniSlo",
    operation: omni.getOmniSlo,
    actions: ["cloudwatch:GetOmniSlo"],
    inject: sloIdentifier,
    resources: (slo: Slo) => [slo.sloArn],
  }),
);

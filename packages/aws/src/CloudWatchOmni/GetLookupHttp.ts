import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { lookupIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import { GetLookup } from "./GetLookup.ts";
import type { Lookup } from "./Lookup.ts";

export const GetLookupHttp = Layer.effect(
  GetLookup,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.GetLookup",
    operation: omni.getLookup,
    actions: ["cloudwatch:GetLookup"],
    inject: lookupIdentifier,
    resources: (lookup: Lookup) => [lookup.lookupArn],
  }),
);

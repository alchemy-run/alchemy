import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { lookupIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import { GetLookupData } from "./GetLookupData.ts";
import type { Lookup } from "./Lookup.ts";

export const GetLookupDataHttp = Layer.effect(
  GetLookupData,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.GetLookupData",
    operation: omni.getLookupData,
    actions: ["cloudwatch:GetLookupData"],
    inject: lookupIdentifier,
    resources: (lookup: Lookup) => [lookup.lookupArn],
  }),
);

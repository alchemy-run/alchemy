import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Layer from "effect/Layer";
import { spaceIdentifier, makeOmniHttpBinding } from "./BindingHttp.ts";
import { ListOmniSlos } from "./ListOmniSlos.ts";
import type { Space } from "./Space.ts";

export const ListOmniSlosHttp = Layer.effect(
  ListOmniSlos,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.ListOmniSlos",
    operation: omni.listOmniSlos,
    actions: ["cloudwatch:ListOmniSlos"],
    inject: spaceIdentifier,
    // `cloudwatch:ListOmniSlos` has no resource type, so it can only be
    // granted on `*`. The call is still confined to the bound space.
    resources: (_space: Space) => ["*"],
  }),
);

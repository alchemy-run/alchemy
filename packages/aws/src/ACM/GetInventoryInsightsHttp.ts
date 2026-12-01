import * as acm from "@distilled.cloud/aws/acm";
import * as Layer from "effect/Layer";
import { makeAcmAccountHttpBinding } from "./BindingHttp.ts";
import { GetInventoryInsights } from "./GetInventoryInsights.ts";

export const GetInventoryInsightsHttp = Layer.effect(
  GetInventoryInsights,
  makeAcmAccountHttpBinding({
    capability: "GetInventoryInsights",
    iamActions: ["acm:GetInventoryInsights"],
    operation: acm.getInventoryInsights,
  }),
);

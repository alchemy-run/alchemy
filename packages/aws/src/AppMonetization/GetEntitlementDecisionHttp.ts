import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Layer from "effect/Layer";
import { makeAppHttpBinding } from "./BindingHttp.ts";
import { GetEntitlementDecision } from "./GetEntitlementDecision.ts";

/**
 * HTTP implementation of {@link GetEntitlementDecision}. At deploy time it
 * grants `appmonetization:GetEntitlementDecision` on the app; at runtime it
 * calls the App Monetization API with the host's credentials, injecting the
 * app's id. Provide this layer on the Function using the binding.
 */
export const GetEntitlementDecisionHttp = Layer.effect(
  GetEntitlementDecision,
  makeAppHttpBinding({
    tag: "AWS.AppMonetization.GetEntitlementDecision",
    operation: appmonetization.getEntitlementDecision,
    actions: ["appmonetization:GetEntitlementDecision"],
  }),
);

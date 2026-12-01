import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Layer from "effect/Layer";
import { makeAppHttpBinding } from "./BindingHttp.ts";
import { PutEvent } from "./PutEvent.ts";

/**
 * HTTP implementation of {@link PutEvent}. At deploy time it grants
 * `appmonetization:PutEvent` on the app; at runtime it calls the App
 * Monetization API with the host's credentials, injecting the app's id.
 * Provide this layer on the Function using the binding.
 */
export const PutEventHttp = Layer.effect(
  PutEvent,
  makeAppHttpBinding({
    tag: "AWS.AppMonetization.PutEvent",
    operation: appmonetization.putEvent,
    actions: ["appmonetization:PutEvent"],
  }),
);

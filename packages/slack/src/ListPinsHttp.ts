import * as Pins from "@distilled.cloud/slack/pins";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { ListPins } from "./ListPins.ts";

/**
 * Bot-token implementation of {@link ListPins}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Pin
 * @provides Slack.ListPins
 */
export const ListPinsHttp = Layer.effect(
  ListPins,
  makeChannelBinding({ name: "ListPins", operation: Pins.listPins }),
);

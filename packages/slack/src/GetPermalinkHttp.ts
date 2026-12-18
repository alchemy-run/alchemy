import * as Chat from "@distilled.cloud/slack/chat";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { GetPermalink } from "./GetPermalink.ts";

/**
 * Bot-token implementation of {@link GetPermalink}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Message
 * @provides Slack.GetPermalink
 */
export const GetPermalinkHttp = Layer.effect(
  GetPermalink,
  makeChannelBinding({ name: "GetPermalink", operation: Chat.getPermalink }),
);

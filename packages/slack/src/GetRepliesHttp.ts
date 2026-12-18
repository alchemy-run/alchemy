import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { GetReplies } from "./GetReplies.ts";

/**
 * Bot-token implementation of {@link GetReplies}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Channel
 * @provides Slack.GetReplies
 */
export const GetRepliesHttp = Layer.effect(
  GetReplies,
  makeChannelBinding({ name: "GetReplies", operation: Conversations.conversationsReplies }),
);

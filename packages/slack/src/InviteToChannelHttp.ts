import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { InviteToChannel } from "./InviteToChannel.ts";

/**
 * Bot-token implementation of {@link InviteToChannel}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Channel
 * @provides Slack.InviteToChannel
 */
export const InviteToChannelHttp = Layer.effect(
  InviteToChannel,
  makeChannelBinding({ name: "InviteToChannel", operation: Conversations.inviteConversation }),
);

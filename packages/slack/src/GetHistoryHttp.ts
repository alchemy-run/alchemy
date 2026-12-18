import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { GetHistory } from "./GetHistory.ts";

/**
 * Bot-token implementation of {@link GetHistory}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Channel
 * @provides Slack.GetHistory
 */
export const GetHistoryHttp = Layer.effect(
  GetHistory,
  makeChannelBinding({ name: "GetHistory", operation: Conversations.conversationsHistory }),
);

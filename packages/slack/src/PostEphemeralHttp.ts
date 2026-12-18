import * as Chat from "@distilled.cloud/slack/chat";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { PostEphemeral } from "./PostEphemeral.ts";

/**
 * Bot-token implementation of {@link PostEphemeral}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Message
 * @provides Slack.PostEphemeral
 */
export const PostEphemeralHttp = Layer.effect(
  PostEphemeral,
  makeChannelBinding({ name: "PostEphemeral", operation: Chat.postEphemeral }),
);

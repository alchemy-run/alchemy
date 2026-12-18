import * as Chat from "@distilled.cloud/slack/chat";
import * as Layer from "effect/Layer";
import { makeChannelBinding } from "./BindingHttp.ts";
import { DeleteMessage } from "./DeleteMessage.ts";

/**
 * Bot-token implementation of {@link DeleteMessage}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Message
 * @provides Slack.DeleteMessage
 */
export const DeleteMessageHttp = Layer.effect(
  DeleteMessage,
  makeChannelBinding({ name: "DeleteMessage", operation: Chat.deleteChat }),
);

import * as Reactions from "@distilled.cloud/slack/reactions";
import * as Layer from "effect/Layer";
import { AddReaction } from "./AddReaction.ts";
import { makeChannelBinding } from "./BindingHttp.ts";

/**
 * Bot-token implementation of {@link AddReaction}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product Reaction
 * @provides Slack.AddReaction
 */
export const AddReactionHttp = Layer.effect(
  AddReaction,
  makeChannelBinding({ name: "AddReaction", operation: Reactions.addReaction }),
);

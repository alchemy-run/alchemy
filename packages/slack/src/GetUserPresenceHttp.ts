import * as Users from "@distilled.cloud/slack/users";
import * as Layer from "effect/Layer";
import { makeWorkspaceBinding } from "./BindingHttp.ts";
import { GetUserPresence } from "./GetUserPresence.ts";

/**
 * Bot-token implementation of {@link GetUserPresence}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product User
 * @provides Slack.GetUserPresence
 */
export const GetUserPresenceHttp = Layer.effect(
  GetUserPresence,
  makeWorkspaceBinding({ name: "GetUserPresence", operation: Users.getPresence }),
);

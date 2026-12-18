import * as Users from "@distilled.cloud/slack/users";
import * as Layer from "effect/Layer";
import { makeWorkspaceBinding } from "./BindingHttp.ts";
import { GetUser } from "./GetUser.ts";

/**
 * Bot-token implementation of {@link GetUser}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product User
 * @provides Slack.GetUser
 */
export const GetUserHttp = Layer.effect(
  GetUser,
  makeWorkspaceBinding({ name: "GetUser", operation: Users.usersInfo }),
);

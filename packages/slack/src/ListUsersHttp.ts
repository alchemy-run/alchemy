import * as Users from "@distilled.cloud/slack/users";
import * as Layer from "effect/Layer";
import { makeWorkspaceBinding } from "./BindingHttp.ts";
import { ListUsers } from "./ListUsers.ts";

/**
 * Bot-token implementation of {@link ListUsers}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product User
 * @provides Slack.ListUsers
 */
export const ListUsersHttp = Layer.effect(
  ListUsers,
  makeWorkspaceBinding({ name: "ListUsers", operation: Users.listUsers }),
);

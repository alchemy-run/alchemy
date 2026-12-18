import * as Users from "@distilled.cloud/slack/users";
import * as Layer from "effect/Layer";
import { makeWorkspaceBinding } from "./BindingHttp.ts";
import { LookupUserByEmail } from "./LookupUserByEmail.ts";

/**
 * Bot-token implementation of {@link LookupUserByEmail}. Provide it on a Worker or
 * Function: it binds the app's bot token into the host as a secret.
 *
 * @layer
 * @product User
 * @provides Slack.LookupUserByEmail
 */
export const LookupUserByEmailHttp = Layer.effect(
  LookupUserByEmail,
  makeWorkspaceBinding({ name: "LookupUserByEmail", operation: Users.lookupByEmail }),
);

import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserSessions } from "./ListUserSessions.ts";

/**
 * {@link ListUserSessions} over the Management API (`GET /users/{user_id}/sessions`), with
 * the host's own Machine to Machine application.
 */
export const ListUserSessionsHttp = Layer.effect(
  ListUserSessions,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserSessions",
    operation: auth0.getSessionsForUser,
    scopes: ["read:sessions"],
  }),
);

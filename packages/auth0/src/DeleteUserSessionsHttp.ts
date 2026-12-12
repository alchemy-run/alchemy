import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserSessions } from "./DeleteUserSessions.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserSessions} over the Management API (`DELETE /users/{user_id}/sessions`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserSessionsHttp = Layer.effect(
  DeleteUserSessions,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserSessions",
    operation: auth0.deleteSessionsForUser,
    scopes: ["delete:sessions"],
  }),
);

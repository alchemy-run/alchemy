import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserLogs } from "./ListUserLogs.ts";

/**
 * {@link ListUserLogs} over the Management API (`GET /users/{id}/logs`), with
 * the host's own Machine to Machine application.
 */
export const ListUserLogsHttp = Layer.effect(
  ListUserLogs,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserLogs",
    operation: auth0.getLogsByUser,
    scopes: ["read:logs"],
  }),
);

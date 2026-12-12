import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListLogs } from "./ListLogs.ts";

/**
 * {@link ListLogs} over the Management API (`GET /logs`), with
 * the host's own Machine to Machine application.
 */
export const ListLogsHttp = Layer.effect(
  ListLogs,
  makeOperationHttpBinding({
    tag: "Auth0.ListLogs",
    operation: auth0.getLogs,
    scopes: ["read:logs"],
  }),
);

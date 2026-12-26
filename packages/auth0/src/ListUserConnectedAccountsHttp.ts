import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserConnectedAccounts } from "./ListUserConnectedAccounts.ts";

/**
 * {@link ListUserConnectedAccounts} over the Management API (`GET /users/{id}/connected-accounts`), with
 * the host's own Machine to Machine application.
 */
export const ListUserConnectedAccountsHttp = Layer.effect(
  ListUserConnectedAccounts,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserConnectedAccounts",
    operation: auth0.getConnectedAccounts,
    scopes: ["read:users"],
  }),
);

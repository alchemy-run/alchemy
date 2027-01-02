import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { LinkUserIdentity } from "./LinkUserIdentity.ts";

/**
 * {@link LinkUserIdentity} over the Management API (`POST /users/{id}/identities`), with
 * the host's own Machine to Machine application.
 */
export const LinkUserIdentityHttp = Layer.effect(
  LinkUserIdentity,
  makeOperationHttpBinding({
    tag: "Auth0.LinkUserIdentity",
    operation: auth0.postIdentities,
    scopes: ["update:users"],
  }),
);

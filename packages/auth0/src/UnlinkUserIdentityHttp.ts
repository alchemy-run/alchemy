import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UnlinkUserIdentity } from "./UnlinkUserIdentity.ts";

/**
 * {@link UnlinkUserIdentity} over the Management API (`DELETE /users/{id}/identities/{provider}/{user_id}`), with
 * the host's own Machine to Machine application.
 */
export const UnlinkUserIdentityHttp = Layer.effect(
  UnlinkUserIdentity,
  makeOperationHttpBinding({
    tag: "Auth0.UnlinkUserIdentity",
    operation: auth0.deleteUserIdentity,
    scopes: ["update:users"],
  }),
);

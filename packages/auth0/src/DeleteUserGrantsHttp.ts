import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserGrants } from "./DeleteUserGrants.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserGrants} over the Management API (`DELETE /grants`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserGrantsHttp = Layer.effect(
  DeleteUserGrants,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserGrants",
    operation: auth0.deleteGrantsByUserId,
    scopes: ["delete:grants"],
  }),
);

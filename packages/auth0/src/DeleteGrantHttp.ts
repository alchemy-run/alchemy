import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteGrant } from "./DeleteGrant.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteGrant} over the Management API (`DELETE /grants/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteGrantHttp = Layer.effect(
  DeleteGrant,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteGrant",
    operation: auth0.deleteGrant,
    scopes: ["delete:grants"],
  }),
);

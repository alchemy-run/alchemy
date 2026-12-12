import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteGroup } from "./DeleteGroup.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteGroup} over the Management API (`DELETE /groups/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteGroupHttp = Layer.effect(
  DeleteGroup,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteGroup",
    operation: auth0.deleteGroup,
    scopes: ["delete:groups"],
  }),
);

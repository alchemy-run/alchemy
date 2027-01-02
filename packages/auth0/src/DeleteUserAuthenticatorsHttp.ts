import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteUserAuthenticators } from "./DeleteUserAuthenticators.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteUserAuthenticators} over the Management API (`DELETE /users/{id}/authenticators`), with
 * the host's own Machine to Machine application.
 */
export const DeleteUserAuthenticatorsHttp = Layer.effect(
  DeleteUserAuthenticators,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteUserAuthenticators",
    operation: auth0.deleteAuthenticators,
    scopes: ["delete:guardian_enrollments"],
  }),
);

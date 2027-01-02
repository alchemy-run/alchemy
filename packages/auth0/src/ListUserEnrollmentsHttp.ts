import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListUserEnrollments } from "./ListUserEnrollments.ts";

/**
 * {@link ListUserEnrollments} over the Management API (`GET /users/{id}/enrollments`), with
 * the host's own Machine to Machine application.
 */
export const ListUserEnrollmentsHttp = Layer.effect(
  ListUserEnrollments,
  makeOperationHttpBinding({
    tag: "Auth0.ListUserEnrollments",
    operation: auth0.getEnrollments,
    scopes: ["read:users"],
  }),
);

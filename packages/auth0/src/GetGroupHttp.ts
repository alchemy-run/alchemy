import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetGroup } from "./GetGroup.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetGroup} over the Management API (`GET /groups/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetGroupHttp = Layer.effect(
  GetGroup,
  makeOperationHttpBinding({
    tag: "Auth0.GetGroup",
    operation: auth0.getGroup,
    scopes: ["read:groups"],
  }),
);

import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { ListGrants } from "./ListGrants.ts";

/**
 * {@link ListGrants} over the Management API (`GET /grants`), with
 * the host's own Machine to Machine application.
 */
export const ListGrantsHttp = Layer.effect(
  ListGrants,
  makeOperationHttpBinding({
    tag: "Auth0.ListGrants",
    operation: auth0.getGrants,
    scopes: ["read:grants"],
  }),
);

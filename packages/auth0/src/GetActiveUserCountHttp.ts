import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetActiveUserCount } from "./GetActiveUserCount.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetActiveUserCount} over the Management API (`GET /stats/active-users`), with
 * the host's own Machine to Machine application.
 */
export const GetActiveUserCountHttp = Layer.effect(
  GetActiveUserCount,
  makeOperationHttpBinding({
    tag: "Auth0.GetActiveUserCount",
    operation: auth0.getActiveUsers,
    scopes: ["read:stats"],
  }),
);

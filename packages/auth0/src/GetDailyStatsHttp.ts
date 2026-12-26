import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetDailyStats } from "./GetDailyStats.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetDailyStats} over the Management API (`GET /stats/daily`), with
 * the host's own Machine to Machine application.
 */
export const GetDailyStatsHttp = Layer.effect(
  GetDailyStats,
  makeOperationHttpBinding({
    tag: "Auth0.GetDailyStats",
    operation: auth0.getDaily,
    scopes: ["read:stats"],
  }),
);

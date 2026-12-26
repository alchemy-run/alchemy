import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetBlockedIp } from "./GetBlockedIp.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetBlockedIp} over the Management API (`GET /anomaly/blocks/ips/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetBlockedIpHttp = Layer.effect(
  GetBlockedIp,
  makeOperationHttpBinding({
    tag: "Auth0.GetBlockedIp",
    operation: auth0.getIpsById,
    scopes: ["read:anomaly_blocks"],
  }),
);

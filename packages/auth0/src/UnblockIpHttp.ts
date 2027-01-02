import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { UnblockIp } from "./UnblockIp.ts";

/**
 * {@link UnblockIp} over the Management API (`DELETE /anomaly/blocks/ips/{id}`), with
 * the host's own Machine to Machine application.
 */
export const UnblockIpHttp = Layer.effect(
  UnblockIp,
  makeOperationHttpBinding({
    tag: "Auth0.UnblockIp",
    operation: auth0.deleteIpsById,
    scopes: ["delete:anomaly_blocks"],
  }),
);

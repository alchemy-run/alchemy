import * as core from "@distilled.cloud/bunny/core";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpPullZoneBinding } from "./PullZoneHttp.ts";
import { PurgeUrl } from "./PurgeUrl.ts";

/**
 * Runtime layer for {@link PurgeUrl} over `POST /purge`. The host's scoped
 * API key holds `PullZone.Purge` on the bound zone, which is what limits the
 * URLs it can purge: the call itself carries no zone id.
 *
 * @layer
 * @provides Bunny.CDN.PurgeUrl
 * @product CDN
 */
export const PurgeUrlHttp = Layer.effect(
  PurgeUrl,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(core.purgeUrl),
    permission: "PullZone.Purge",
    bind: (bind, zone) => bind`Bunny.CDN.PurgeUrl(${zone})`,
    makeClient: (purge) => (request) => purge(request),
  }),
);

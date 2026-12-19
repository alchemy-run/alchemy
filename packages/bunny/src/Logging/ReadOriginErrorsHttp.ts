import * as originErrors from "@distilled.cloud/bunny/origin-errors";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpPullZoneBinding } from "../CDN/PullZoneHttp.ts";
import { ReadOriginErrors } from "./ReadOriginErrors.ts";

/**
 * Runtime layer for {@link ReadOriginErrors} over the origin error API
 * (`cdn-origin-logging.bunny.net`). The host's scoped API key holds
 * `PullZone.Read` on the bound zone: the API refuses `PullZone.Logs`.
 *
 * @layer
 * @provides Bunny.Logging.ReadOriginErrors
 * @product Logging
 */
export const ReadOriginErrorsHttp = Layer.effect(
  ReadOriginErrors,
  makeHttpPullZoneBinding({
    operations: BunnyBindings.withCredentials(originErrors.listOriginErrorLogs),
    permission: "PullZone.Read",
    bind: (bind, zone) => bind`Bunny.Logging.ReadOriginErrors(${zone})`,
    makeClient: (list, pullZoneId) => (request) =>
      Effect.flatMap(pullZoneId, (pullZoneId) => list({ ...request, pullZoneId })),
  }),
);

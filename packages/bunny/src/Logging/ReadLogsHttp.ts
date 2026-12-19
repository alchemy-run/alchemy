import * as logging from "@distilled.cloud/bunny/logging";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpPullZoneBinding } from "../CDN/PullZoneHttp.ts";
import { ReadLogs } from "./ReadLogs.ts";

/**
 * Runtime layer for {@link ReadLogs} over the logging API
 * (`logging.bunnycdn.com`). The host's scoped API key holds `PullZone.Logs`
 * on the bound zone.
 *
 * @layer
 * @provides Bunny.Logging.ReadLogs
 * @product Logging
 */
export const ReadLogsHttp = Layer.effect(
  ReadLogs,
  makeHttpPullZoneBinding({
    operations: Effect.all({
      listLogs: BunnyBindings.withCredentials(logging.listPullZoneLogs),
      getLog: BunnyBindings.withCredentials(logging.getPullZoneLog),
    }),
    permission: "PullZone.Logs",
    bind: (bind, zone) => bind`Bunny.Logging.ReadLogs(${zone})`,
    makeClient: (operations, pullZoneId) => ({
      listLogs: (request) =>
        Effect.flatMap(pullZoneId, (pullZoneId) => operations.listLogs({ ...request, pullZoneId })),
      getLog: (request) =>
        Effect.flatMap(pullZoneId, (pullZoneId) => operations.getLog({ ...request, pullZoneId })),
    }),
  }),
);

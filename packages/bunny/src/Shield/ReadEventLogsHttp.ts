import * as shield from "@distilled.cloud/bunny/shield";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { ReadEventLogs } from "./ReadEventLogs.ts";
import { makeHttpShieldZoneBinding } from "./ZoneHttp.ts";

/**
 * Runtime layer for {@link ReadEventLogs} over the Shield API's
 * `/shield/event-logs/*`. The host's scoped API key holds `Shield.Logs` on
 * the bound zone.
 *
 * @layer
 * @provides Bunny.Shield.ReadEventLogs
 * @product Shield
 */
export const ReadEventLogsHttp = Layer.effect(
  ReadEventLogs,
  makeHttpShieldZoneBinding({
    operations: Effect.all({
      get: BunnyBindings.withCredentials(shield.getEventLogs),
      search: BunnyBindings.withCredentials(shield.searchEventLogs),
      export: BunnyBindings.withCredentials(shield.exportEventLogs),
    }),
    permission: "Shield.Logs",
    bind: (bind, zone) => bind`Bunny.Shield.ReadEventLogs(${zone})`,
    makeClient: (operations, shieldZoneId) => ({
      getEventLogs: (request) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.get({ ...request, shieldZoneId }),
        ),
      searchEventLogs: (request) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.search({ ...request, shieldZoneId }),
        ),
      exportEventLogs: (request) =>
        Effect.flatMap(shieldZoneId, (shieldZoneId) =>
          operations.export({ ...request, shieldZoneId }),
        ),
    }),
  }),
);

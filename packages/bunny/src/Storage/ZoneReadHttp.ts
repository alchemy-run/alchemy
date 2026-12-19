import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpZoneBinding, type ZoneOperations } from "./ZoneHttp.ts";
import { type ReadZoneClient, ZoneRead } from "./ZoneRead.ts";

/**
 * Runtime layer for {@link ZoneRead} over the Edge Storage HTTP API. The host
 * holds the zone's read-only password.
 *
 * @layer
 * @provides Bunny.Storage.ZoneRead
 * @product Edge Storage
 */
export const ReadZoneHttp = Layer.effect(
  ZoneRead,
  Effect.suspend(() =>
    makeHttpZoneBinding({
      access: "read",
      bind: (bind, zone) => bind`Bunny.Storage.ReadZone(${zone})`,
      makeClient: makeReadZoneClient,
    }),
  ),
);

/** Build the read-only client over resolved storage operations and a bound zone. */
export const makeReadZoneClient = (
  operations: ZoneOperations,
  zone: BunnyBindings.StorageZoneAccess,
): ReadZoneClient => ({
  listFiles: (path) => operations.listFiles(zone, { path }),
  downloadFile: (path) => operations.downloadFile(zone, { path }),
});

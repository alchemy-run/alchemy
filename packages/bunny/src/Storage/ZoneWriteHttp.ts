import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpZoneBinding, type ZoneOperations } from "./ZoneHttp.ts";
import { type WriteZoneClient, ZoneWrite } from "./ZoneWrite.ts";

/**
 * Runtime layer for {@link ZoneWrite} over the Edge Storage HTTP API. The
 * host holds the zone's password.
 *
 * @layer
 * @provides Bunny.Storage.ZoneWrite
 * @product Edge Storage
 */
export const WriteZoneHttp = Layer.effect(
  ZoneWrite,
  Effect.suspend(() =>
    makeHttpZoneBinding({
      access: "write",
      bind: (bind, zone) => bind`Bunny.Storage.WriteZone(${zone})`,
      makeClient: makeWriteZoneClient,
    }),
  ),
);

/** Build the write client over resolved storage operations and a bound zone. */
export const makeWriteZoneClient = (
  operations: ZoneOperations,
  zone: BunnyBindings.StorageZoneAccess,
): WriteZoneClient => ({
  uploadFile: (path, body, options) =>
    operations.uploadFile(zone, { path, body, checksum: options?.checksum }),
  deleteFile: (path) => operations.deleteFile(zone, { path }),
});

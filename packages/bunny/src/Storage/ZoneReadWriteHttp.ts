import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as BunnyBindings from "../BunnyBindings.ts";
import { makeHttpZoneBinding, type ZoneOperations } from "./ZoneHttp.ts";
import { makeReadZoneClient } from "./ZoneReadHttp.ts";
import { type ReadWriteZoneClient, ZoneReadWrite } from "./ZoneReadWrite.ts";
import { makeWriteZoneClient } from "./ZoneWriteHttp.ts";

/**
 * Runtime layer for {@link ZoneReadWrite} over the Edge Storage HTTP API.
 * The host holds the zone's password.
 *
 * @layer
 * @provides Bunny.Storage.ZoneReadWrite
 * @product Edge Storage
 */
export const ReadWriteZoneHttp = Layer.effect(
  ZoneReadWrite,
  Effect.suspend(() =>
    makeHttpZoneBinding({
      access: "write",
      bind: (bind, zone) => bind`Bunny.Storage.ReadWriteZone(${zone})`,
      makeClient: makeReadWriteZoneClient,
    }),
  ),
);

/** Build the combined client over resolved storage operations and a bound zone. */
export const makeReadWriteZoneClient = (
  operations: ZoneOperations,
  zone: BunnyBindings.StorageZoneAccess,
): ReadWriteZoneClient => ({
  ...makeReadZoneClient(operations, zone),
  ...makeWriteZoneClient(operations, zone),
});

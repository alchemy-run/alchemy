import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeHttpZoneBinding, type ZoneOperations } from "./ZoneHttp.ts";
import { makeReadZoneClient } from "./ZoneReadHttp.ts";
import { type ReadWriteZoneClient, ZoneReadWrite } from "./ZoneReadWrite.ts";
import { makeWriteZoneClient } from "./ZoneWriteHttp.ts";

/**
 * Runtime layer for {@link ZoneReadWrite} over the bunny.net API. The host's
 * scoped key may update this zone and read its statistics.
 *
 * @layer
 * @provides Bunny.DNS.ZoneReadWrite
 * @product Bunny DNS
 */
export const ReadWriteZoneHttp = Layer.effect(
  ZoneReadWrite,
  Effect.suspend(() =>
    makeHttpZoneBinding({
      permissions: ["DnsZone.Update", "DnsZone.Statistics"],
      bind: (bind, zone) => bind`Bunny.DNS.ReadWriteZone(${zone})`,
      makeClient: makeReadWriteZoneClient,
    }),
  ),
);

/** Build the combined client over resolved DNS operations and the bound zone's id. */
export const makeReadWriteZoneClient = (
  operations: ZoneOperations,
  zoneId: Effect.Effect<number>,
): ReadWriteZoneClient => ({
  ...makeReadZoneClient(operations, zoneId),
  ...makeWriteZoneClient(operations, zoneId),
});

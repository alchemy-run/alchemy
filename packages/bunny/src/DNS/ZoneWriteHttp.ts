import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { desiredOf, toAttrs } from "./internal.ts";
import { DnsRecordUnexpectedResponse } from "./Record.ts";
import { makeHttpZoneBinding, type ZoneOperations } from "./ZoneHttp.ts";
import { type WriteZoneClient, ZoneWrite } from "./ZoneWrite.ts";

/**
 * Runtime layer for {@link ZoneWrite} over the bunny.net API. The host's
 * scoped key may update this zone.
 *
 * @layer
 * @provides Bunny.DNS.ZoneWrite
 * @product Bunny DNS
 */
export const WriteZoneHttp = Layer.effect(
  ZoneWrite,
  Effect.suspend(() =>
    makeHttpZoneBinding({
      permissions: ["DnsZone.Update"],
      bind: (bind, zone) => bind`Bunny.DNS.WriteZone(${zone})`,
      makeClient: makeWriteZoneClient,
    }),
  ),
);

/** Build the write client over resolved DNS operations and the bound zone's id. */
export const makeWriteZoneClient = (
  operations: ZoneOperations,
  zoneId: Effect.Effect<number>,
): WriteZoneClient => ({
  addRecord: (record) =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      const created = yield* operations.addRecord({
        zoneId: id,
        Name: record.name ?? "",
        ...desiredOf(record),
      });
      if (created.Id === undefined) {
        return yield* new DnsRecordUnexpectedResponse({
          message: `bunny.net added a ${record.type} record to DNS zone ${id} without an id`,
        });
      }
      return toAttrs(id, record.type, { ...created, Id: created.Id });
    }),
  updateRecord: (recordId, record) =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      yield* operations.updateRecord({ zoneId: id, id: recordId, ...desiredOf(record) });
    }),
  deleteRecord: (recordId) =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      yield* operations.deleteRecord({ zoneId: id, id: recordId });
    }),
  importRecords: (zoneFile) =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      const result = yield* operations.importRecords({ zoneId: id, body: zoneFile });
      return {
        successful: result.RecordsSuccessful ?? 0,
        failed: result.RecordsFailed ?? 0,
        skipped: result.RecordsSkipped ?? 0,
      };
    }),
});

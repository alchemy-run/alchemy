import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { toAttrs, toZoneAttrs, TYPES, typeNameOf } from "./internal.ts";
import { makeHttpZoneBinding, type ZoneOperations } from "./ZoneHttp.ts";
import { type ReadZoneClient, ZoneRead } from "./ZoneRead.ts";

/**
 * Runtime layer for {@link ZoneRead} over the bunny.net API. The host's
 * scoped key may read this zone and its statistics.
 *
 * @layer
 * @provides Bunny.DNS.ZoneRead
 * @product Bunny DNS
 */
export const ReadZoneHttp = Layer.effect(
  ZoneRead,
  Effect.suspend(() =>
    makeHttpZoneBinding({
      permissions: ["DnsZone.Read", "DnsZone.Statistics"],
      bind: (bind, zone) => bind`Bunny.DNS.ReadZone(${zone})`,
      makeClient: makeReadZoneClient,
    }),
  ),
);

/** A chart without the holes the API's types allow. */
const chartOf = (chart: { [key: string]: number | undefined } | null | undefined) =>
  Object.fromEntries(
    Object.entries(chart ?? {}).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, value] as const],
    ),
  );

/** Build the read-only client over resolved DNS operations and the bound zone's id. */
export const makeReadZoneClient = (
  operations: ZoneOperations,
  zoneId: Effect.Effect<number>,
): ReadZoneClient => ({
  getZone: () =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      // Lite view: the settings without the records.
      const zone = yield* operations.getZone({ id, view: 1 });
      const { ds: _ds, ...settings } = toZoneAttrs(
        {
          ...zone,
          Id: id,
          Domain: zone.Domain ?? "",
          Nameserver1: zone.Nameserver1 ?? "",
          Nameserver2: zone.Nameserver2 ?? "",
        },
        undefined,
      );
      return settings;
    }),
  listRecords: (options) =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      const records = yield* Stream.runCollect(
        operations.listRecords.items({
          zoneId: id,
          page: 1,
          perPage: 1000,
          type: options?.type === undefined ? undefined : TYPES[options.type],
          search: options?.search,
        }),
      );
      return [...records].flatMap((record) =>
        record.Id === undefined
          ? []
          : [toAttrs(id, typeNameOf(record.Type), { ...record, Id: record.Id })],
      );
    }),
  exportZone: () =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      const exported = yield* operations.exportZone({ id });
      return yield* exported.body.pipe(Stream.decodeText, Stream.mkString);
    }),
  getStatistics: (options) =>
    Effect.gen(function* () {
      const id = yield* zoneId;
      const statistics = yield* operations.getStatistics({ id, ...options });
      return {
        totalQueriesServed: statistics.TotalQueriesServed ?? 0,
        queriesServedChart: chartOf(statistics.QueriesServedChart),
        normalQueriesServedChart: chartOf(statistics.NormalQueriesServedChart),
        smartQueriesServedChart: chartOf(statistics.SmartQueriesServedChart),
        queriesByTypeChart: chartOf(statistics.QueriesByTypeChart),
      };
    }),
});

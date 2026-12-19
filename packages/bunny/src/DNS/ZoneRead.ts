import type {
  ExportDnsZoneError,
  GetDnsZoneError,
  GetDnsZoneStatisticsError,
  ListDnsRecordsError,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { HttpClientError } from "effect/http/HttpClientError";
import type { RecordAttributes, RecordType } from "./Record.ts";
import type { Zone, ZoneAttributes } from "./Zone.ts";

/**
 * Binding that lets runtime code read a bunny.net DNS zone: its settings,
 * its records, a BIND export of them and its query statistics. It can't
 * change anything.
 *
 * The host's scoped API key gets `DnsZone.Read` and `DnsZone.Statistics`,
 * limited to this zone: it is refused on every other zone and on every
 * write. Works on any host: a bunny Edge Script, a Cloudflare Worker, a
 * Lambda. Provide {@link ReadZoneHttp} on the host.
 *
 * A host has one key, holding the permissions of all its bunny.net bindings
 * over all the zones they bind: a host that also binds `WriteZone`, on this
 * zone or another, can write both. Keep a reader on a host of its own.
 *
 * ### Reading a zone at runtime
 * **Example:** List records from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Zone = Bunny.DNS.Zone("Zone", { domain: "example.com" });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const zone = yield* Zone;
 *     const dns = yield* Bunny.DNS.ReadZone(zone);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const addresses = yield* dns.listRecords({ type: "A" });
 *         return yield* HttpServerResponse.json(
 *           addresses.map((record) => ({ name: record.name, value: record.value })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.DNS.ReadZoneHttp)),
 * ) {}
 * ```
 *
 * **Example:** Check the delegation and export the zone file
 * ```typescript
 * const zone = yield* dns.getZone();
 * if (!zone.nameserversDetected) {
 *   yield* Effect.log(`delegate ${zone.domain} to ${zone.nameservers.join(", ")}`);
 * }
 * // The records as a BIND zone file.
 * const zoneFile = yield* dns.exportZone();
 * ```
 *
 * **Example:** Query statistics for a date range
 * ```typescript
 * const statistics = yield* dns.getStatistics({
 *   dateFrom: "2026-12-01",
 *   dateTo: "2026-12-19",
 * });
 * yield* Effect.log(`${statistics.totalQueriesServed} queries served`);
 * ```
 *
 * @binding
 * @product Bunny DNS
 */
export interface ZoneRead extends Binding.Service<
  ZoneRead,
  "Bunny.DNS.ZoneRead",
  (zone: Zone) => Effect.Effect<ReadZoneClient>
> {}

export const ZoneRead = Binding.Service<ZoneRead>("Bunny.DNS.ZoneRead");

/** Bind read access to a DNS zone: `yield* Bunny.DNS.ReadZone(zone)`. */
export const ReadZone = ZoneRead;

/**
 * A record as the zone bindings return it: the attributes of a
 * `Bunny.DNS.Record`. `Flatten` is a type bunny.net no longer creates, which
 * an old zone may still hold.
 */
export interface ZoneRecord extends Omit<RecordAttributes, "type"> {
  /** Type of the record. */
  type: RecordType | "Flatten";
}

/**
 * A zone's settings as the zone bindings return them: the attributes of a
 * `Bunny.DNS.Zone`, without the DS record, which bunny.net only returns when
 * DNSSEC is enabled.
 */
export type ZoneSettings = Omit<ZoneAttributes, "ds">;

/** Options of {@link ReadZoneClient.listRecords}. */
export interface ListRecordsOptions {
  /** Only records of this type. */
  type?: RecordType;
  /** Only records whose name or value contains this text. */
  search?: string;
}

/** Options of {@link ReadZoneClient.getStatistics}. */
export interface ZoneStatisticsOptions {
  /**
   * First day of the range, as an ISO 8601 date.
   * @default 30 days ago
   */
  dateFrom?: string;
  /**
   * Last day of the range, as an ISO 8601 date.
   * @default today
   */
  dateTo?: string;
}

/** Query statistics of a DNS zone. The charts are keyed by time, or by record type. */
export interface ZoneStatistics {
  /** Queries answered in the range. */
  totalQueriesServed: number;
  /** Queries answered, per point in time. */
  queriesServedChart: Record<string, number>;
  /** Queries answered without smart routing, per point in time. */
  normalQueriesServedChart: Record<string, number>;
  /** Queries answered with smart routing, per point in time. */
  smartQueriesServedChart: Record<string, number>;
  /** Queries answered, per record type. */
  queriesByTypeChart: Record<string, number>;
}

/** Read-only operations on the bound DNS zone. */
export interface ReadZoneClient {
  /** The zone's settings: its domain, nameservers, logging and DNSSEC state. */
  getZone(): Effect.Effect<ZoneSettings, GetDnsZoneError, RuntimeContext>;
  /** Every record of the zone, across all pages, optionally filtered. */
  listRecords(
    options?: ListRecordsOptions,
  ): Effect.Effect<ZoneRecord[], ListDnsRecordsError, RuntimeContext>;
  /** The zone's records as a BIND zone file. An empty zone exports an empty file. */
  exportZone(): Effect.Effect<string, ExportDnsZoneError | HttpClientError, RuntimeContext>;
  /** How many queries the zone answered, by default over the last 30 days. */
  getStatistics(
    options?: ZoneStatisticsOptions,
  ): Effect.Effect<ZoneStatistics, GetDnsZoneStatisticsError, RuntimeContext>;
}

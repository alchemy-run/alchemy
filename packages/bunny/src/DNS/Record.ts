import * as core from "@distilled.cloud/bunny/core";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a DNS record without an id. */
export class DnsRecordUnexpectedResponse extends Data.TaggedError("DnsRecordUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * Type of a DNS record. `Redirect`, `PullZone` and `Script` are bunny.net's
 * own: an HTTP redirect, and an alias to a pull zone or an Edge Script.
 */
export type RecordType =
  | "A"
  | "AAAA"
  | "CNAME"
  | "TXT"
  | "MX"
  | "SRV"
  | "CAA"
  | "NS"
  | "PTR"
  | "Redirect"
  | "PullZone"
  | "Script"
  | "HTTPS"
  | "SVCB"
  | "TLSA";

/** Health check that takes a record out of rotation while it fails. */
export type RecordMonitorType = "none" | "ping" | "http" | "monitor";

/** How bunny.net picks between records of the same name. */
export type RecordSmartRoutingType = "none" | "latency" | "geolocation";

export interface RecordProps {
  /**
   * Id of the DNS zone the record belongs to, e.g. `zone.zoneId`.
   *
   * Changing it replaces the record.
   */
  zoneId: number;
  /**
   * Type of the record.
   *
   * Changing it replaces the record.
   */
  type: RecordType;
  /**
   * Name of the record relative to the zone, e.g. `www`. Leave it out for
   * the zone apex.
   *
   * Changing it replaces the record: bunny.net ignores a new name on update.
   * @default ""
   */
  name?: string;
  /**
   * Value of the record: an address for `A`/`AAAA`, a hostname for
   * `CNAME`/`MX`/`NS`/`PTR`/`SRV`, the text for `TXT`, the URL for
   * `Redirect`, the issuer for `CAA`. Not used by `PullZone` and `Script`
   * records, which take `pullZoneId` or `scriptId`.
   */
  value?: string;
  /**
   * Time to live, in seconds.
   * @default 300
   */
  ttl?: number;
  /**
   * Priority of an `MX`, `SRV`, `HTTPS` or `SVCB` record.
   * @default 0
   */
  priority?: number;
  /**
   * Weight of an `SRV` record, or the share of answers an `A`/`AAAA`/`CNAME`
   * record gets among records of the same name. Not managed on `Redirect`
   * records, where bunny.net sets it.
   * @default 0
   */
  weight?: number;
  /**
   * Port of an `SRV` record.
   * @default 0
   */
  port?: number;
  /**
   * Flags of a `CAA` record (`0`, or `128` for critical).
   * @default 0
   */
  flags?: number;
  /**
   * Tag of a `CAA` record: `issue`, `issuewild` or `iodef`.
   */
  tag?: string;
  /**
   * Id of the pull zone a `PullZone` record points at.
   */
  pullZoneId?: number;
  /**
   * Id of the Edge Script a `Script` record points at.
   */
  scriptId?: number;
  /**
   * Whether bunny.net proxies the record through its CDN. bunny.net creates
   * a pull zone for it and removes it with the record. Not managed on
   * `Redirect` records, which are always proxied.
   * @default false
   */
  accelerated?: boolean;
  /**
   * Whether the record is kept but not served.
   * @default false
   */
  disabled?: boolean;
  /**
   * Note shown next to the record in the dashboard.
   */
  comment?: string;
  /**
   * Health check that takes the record out of rotation while it fails.
   * @default "none"
   */
  monitorType?: RecordMonitorType;
  /**
   * How bunny.net picks this record among records of the same name:
   * by lowest latency to `latencyZone`, or by distance to
   * `geolocationLatitude`/`geolocationLongitude`.
   * @default "none"
   */
  smartRoutingType?: RecordSmartRoutingType;
  /**
   * Code of the bunny.net region the record serves under `latency` routing,
   * e.g. `DE`.
   */
  latencyZone?: string;
  /**
   * Latitude of the record's location under `geolocation` routing.
   */
  geolocationLatitude?: number;
  /**
   * Longitude of the record's location under `geolocation` routing.
   */
  geolocationLongitude?: number;
  /**
   * Whether bunny.net issues a certificate for the record's hostname when
   * it points at a pull zone.
   * @default true
   */
  autoSslIssuance?: boolean;
}

export interface RecordAttributes {
  /** Numeric id of the record. */
  recordId: number;
  /** Id of the DNS zone the record belongs to. */
  zoneId: number;
  /** Type of the record. */
  type: RecordType;
  /** Name of the record relative to the zone; empty for the apex. */
  name: string;
  /** Value of the record. For `PullZone` and `Script` records, the target's name. */
  value: string;
  /** Time to live, in seconds. */
  ttl: number;
  /** Priority of an `MX`, `SRV`, `HTTPS` or `SVCB` record. */
  priority: number;
  /** Weight of the record. */
  weight: number;
  /** Port of an `SRV` record. */
  port: number;
  /** Flags of a `CAA` record. */
  flags: number;
  /** Tag of a `CAA` record. */
  tag: string | undefined;
  /** Id of the pull zone or Edge Script a `PullZone` or `Script` record points at. */
  linkId: number | undefined;
  /** Whether bunny.net proxies the record through its CDN. */
  accelerated: boolean;
  /** Id of the pull zone bunny.net created to proxy the record. */
  acceleratedPullZoneId: number | undefined;
  /** Whether the record is kept but not served. */
  disabled: boolean;
  /** Note shown next to the record in the dashboard. */
  comment: string | undefined;
  /** Health check on the record. */
  monitorType: RecordMonitorType;
  /** How bunny.net picks this record among records of the same name. */
  smartRoutingType: RecordSmartRoutingType;
  /** Region the record serves under `latency` routing. */
  latencyZone: string | undefined;
  /** Latitude of the record's location under `geolocation` routing. */
  geolocationLatitude: number | undefined;
  /** Longitude of the record's location under `geolocation` routing. */
  geolocationLongitude: number | undefined;
  /** Whether bunny.net issues a certificate for the record's hostname. */
  autoSslIssuance: boolean;
}

export type Record = Resource<"Bunny.DNS.Record", RecordProps, RecordAttributes, never, Providers>;

/**
 * A record in a bunny.net DNS zone.
 *
 * A zone may hold several records of the same type and name (round robin,
 * or smart routing between them), so a record is identified by the id
 * bunny.net assigns it. It belongs to its zone: deleting the zone deletes
 * its records.
 * @see https://docs.bunny.net/docs/dns-records
 *
 * ### Address records
 * **Example:** A record for a subdomain
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const www = yield* Bunny.DNS.Record("Www", {
 *   zoneId: zone.zoneId,
 *   type: "A",
 *   name: "www",
 *   value: "203.0.113.10",
 *   ttl: 60,
 * });
 * ```
 *
 * **Example:** AAAA record at the zone apex
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const apex = yield* Bunny.DNS.Record("Apex", {
 *   zoneId: zone.zoneId,
 *   type: "AAAA",
 *   value: "2001:db8::10",
 * });
 * ```
 *
 * ### Mail and verification
 * **Example:** MX record with a priority
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const mail = yield* Bunny.DNS.Record("Mail", {
 *   zoneId: zone.zoneId,
 *   type: "MX",
 *   value: "mail.example.net",
 *   priority: 10,
 * });
 * ```
 *
 * **Example:** TXT record for SPF
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const spf = yield* Bunny.DNS.Record("Spf", {
 *   zoneId: zone.zoneId,
 *   type: "TXT",
 *   value: "v=spf1 include:_spf.example.net -all",
 *   comment: "outbound mail",
 * });
 * ```
 *
 * ### Services and certificates
 * **Example:** SRV record
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const sip = yield* Bunny.DNS.Record("Sip", {
 *   zoneId: zone.zoneId,
 *   type: "SRV",
 *   name: "_sip._tcp",
 *   value: "sip.example.net",
 *   priority: 1,
 *   weight: 5,
 *   port: 5060,
 * });
 * ```
 *
 * **Example:** CAA record allowing one issuer
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const caa = yield* Bunny.DNS.Record("Caa", {
 *   zoneId: zone.zoneId,
 *   type: "CAA",
 *   value: "letsencrypt.org",
 *   flags: 0,
 *   tag: "issue",
 * });
 * ```
 *
 * ### Pointing at bunny.net
 * **Example:** Alias a hostname to a pull zone
 * ```typescript
 * const zone = Bunny.DNS.Zone.lookup({ domain: "example.com" });
 * const cdn = yield* Bunny.DNS.Record("Cdn", {
 *   zoneId: zone.zoneId,
 *   type: "PullZone",
 *   name: "cdn",
 *   pullZoneId: 123456,
 * });
 * ```
 *
 * ### Smart routing
 * **Example:** Answer with the record closest to the visitor
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const europe = yield* Bunny.DNS.Record("Europe", {
 *   zoneId: zone.zoneId,
 *   type: "A",
 *   name: "app",
 *   value: "203.0.113.10",
 *   smartRoutingType: "geolocation",
 *   geolocationLatitude: 50.11,
 *   geolocationLongitude: 8.68,
 * });
 * const america = yield* Bunny.DNS.Record("America", {
 *   zoneId: zone.zoneId,
 *   type: "A",
 *   name: "app",
 *   value: "203.0.113.20",
 *   smartRoutingType: "geolocation",
 *   geolocationLatitude: 40.71,
 *   geolocationLongitude: -74.01,
 * });
 * ```
 *
 * @resource
 * @product Bunny DNS
 */
export const Record = Resource<Record>("Bunny.DNS.Record");

// bunny.net also lists a `Flatten` type (6); the API refuses to create one
// ("Unknown record type"), so it isn't offered.
const TYPES: { readonly [K in RecordType]: core.DnsRecordTypes } = {
  A: 0,
  AAAA: 1,
  CNAME: 2,
  TXT: 3,
  MX: 4,
  Redirect: 5,
  PullZone: 7,
  SRV: 8,
  CAA: 9,
  PTR: 10,
  Script: 11,
  NS: 12,
  SVCB: 13,
  HTTPS: 14,
  TLSA: 15,
};

const MONITOR_TYPES = ["none", "ping", "http", "monitor"] as const;
const SMART_ROUTING_TYPES = ["none", "latency", "geolocation"] as const;

const DEFAULT_TTL = 300;

/** The id a `PullZone` or `Script` record links to, if it is one. */
const linkIdOf = (props: RecordProps) =>
  props.type === "PullZone"
    ? props.pullZoneId
    : props.type === "Script"
      ? props.scriptId
      : undefined;

const toAttrs = (zoneId: number, type: RecordType, record: core.DnsRecordModel & { Id: number }) =>
  ({
    recordId: record.Id,
    zoneId,
    type,
    name: record.Name ?? "",
    value: record.Value ?? "",
    ttl: record.Ttl ?? DEFAULT_TTL,
    priority: record.Priority ?? 0,
    weight: record.Weight ?? 0,
    port: record.Port ?? 0,
    flags: record.Flags ?? 0,
    tag: record.Tag || undefined,
    linkId: record.LinkName ? Number(record.LinkName) : undefined,
    accelerated: record.Accelerated ?? false,
    acceleratedPullZoneId: record.AcceleratedPullZoneId || undefined,
    disabled: record.Disabled ?? false,
    comment: record.Comment || undefined,
    monitorType: MONITOR_TYPES[record.MonitorType ?? 0],
    smartRoutingType: SMART_ROUTING_TYPES[record.SmartRoutingType ?? 0],
    latencyZone: record.LatencyZone || undefined,
    geolocationLatitude: record.GeolocationLatitude,
    geolocationLongitude: record.GeolocationLongitude,
    autoSslIssuance: record.AutoSslIssuance ?? true,
  }) satisfies RecordAttributes;

/**
 * The settings `props` asks for, as the update call takes them. A `null`
 * member leaves that setting as it is.
 */
const desiredOf = (props: RecordProps) => {
  // bunny.net proxies every redirect and weights it itself.
  const redirect = props.type === "Redirect";
  const routing = props.smartRoutingType ?? "none";
  return {
    Type: TYPES[props.type],
    Ttl: props.ttl ?? DEFAULT_TTL,
    Value: linkIdOf(props) === undefined ? (props.value ?? "") : null,
    Priority: props.priority ?? 0,
    Weight: redirect ? null : (props.weight ?? 0),
    Port: props.port ?? 0,
    Flags: props.flags ?? 0,
    Tag: props.tag ?? "",
    PullZoneId: props.type === "PullZone" ? (props.pullZoneId ?? null) : null,
    ScriptId: props.type === "Script" ? (props.scriptId ?? null) : null,
    Accelerated: redirect ? null : (props.accelerated ?? false),
    Disabled: props.disabled ?? false,
    // An empty comment clears it.
    Comment: props.comment ?? "",
    MonitorType: MONITOR_TYPES.indexOf(props.monitorType ?? "none"),
    SmartRoutingType: SMART_ROUTING_TYPES.indexOf(routing),
    // The location is only read under its own routing type, and bunny.net
    // keeps the last one otherwise.
    LatencyZone: routing === "latency" ? (props.latencyZone ?? null) : null,
    GeolocationLatitude: routing === "geolocation" ? (props.geolocationLatitude ?? null) : null,
    GeolocationLongitude: routing === "geolocation" ? (props.geolocationLongitude ?? null) : null,
    AutoSslIssuance: props.autoSslIssuance ?? true,
  };
};

/** True when the record already has every setting `props` manages. */
const inSync = (record: core.DnsRecordModel, props: RecordProps) => {
  const desired = desiredOf(props);
  const linkId = linkIdOf(props);
  const same = <T>(want: T | null, have: T) => want === null || want === have;
  return (
    same(desired.Ttl, record.Ttl ?? DEFAULT_TTL) &&
    same(desired.Value, record.Value ?? "") &&
    (linkId === undefined || record.LinkName === String(linkId)) &&
    same(desired.Priority, record.Priority ?? 0) &&
    same(desired.Weight, record.Weight ?? 0) &&
    same(desired.Port, record.Port ?? 0) &&
    same(desired.Flags, record.Flags ?? 0) &&
    same(desired.Tag, record.Tag ?? "") &&
    same(desired.Accelerated, record.Accelerated ?? false) &&
    same(desired.Disabled, record.Disabled ?? false) &&
    same(desired.Comment, record.Comment ?? "") &&
    same(desired.MonitorType, record.MonitorType ?? 0) &&
    same(desired.SmartRoutingType, record.SmartRoutingType ?? 0) &&
    same(desired.LatencyZone, record.LatencyZone ?? "") &&
    same(desired.GeolocationLatitude, record.GeolocationLatitude ?? 0) &&
    same(desired.GeolocationLongitude, record.GeolocationLongitude ?? 0) &&
    same(desired.AutoSslIssuance, record.AutoSslIssuance ?? true)
  );
};

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

export const RecordProvider = () =>
  Provider.effect(
    Record,
    Effect.gen(function* () {
      const add = yield* core.addDnsRecord;
      const update = yield* core.updateDnsRecord;
      const del = yield* core.deleteDnsRecord;
      const getZone = yield* core.getDnsZone;

      /**
       * The record with this id, or, when the id is unknown or gone, the
       * first record of the zone with the same type, name and target.
       */
      const observe = Effect.fn(function* (recordId: number | undefined, props: RecordProps) {
        const zone = yield* getZone({ id: props.zoneId }).pipe(
          Effect.catchTag("DnsZoneNotFound", () => Effect.undefined),
        );
        const records = zone?.Records ?? [];
        const linkId = linkIdOf(props);
        const found =
          records.find((record) => recordId !== undefined && record.Id === recordId) ??
          records.find(
            (record) =>
              record.Type === TYPES[props.type] &&
              sameName(record.Name, props.name) &&
              (linkId === undefined
                ? (record.Value ?? "") === (props.value ?? "")
                : record.LinkName === String(linkId)),
          );
        return found?.Id === undefined ? undefined : { ...found, Id: found.Id };
      });

      return {
        stables: ["recordId", "zoneId", "type", "name"],

        // A record has no name of its own to recognise, and it is deleted
        // with its zone, so there is nothing to list.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            news.zoneId !== output.zoneId ||
            news.type !== output.type ||
            !sameName(news.name, output.name)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        // A record is owned through its zone, so one found by its type,
        // name and value is ours.
        read: Effect.fn(function* ({ olds, output }) {
          if (!olds) return undefined;
          const record = yield* observe(output?.recordId, olds);
          return record ? toAttrs(olds.zoneId, olds.type, record) : undefined;
        }),

        reconcile: Effect.fn(function* ({ news, output }) {
          const desired = desiredOf(news);

          // Observe, then ensure.
          const observed = yield* observe(output?.recordId, news);
          if (!observed) {
            const created = yield* add({ zoneId: news.zoneId, Name: news.name ?? "", ...desired });
            if (created.Id === undefined) {
              return yield* new DnsRecordUnexpectedResponse({
                message: `bunny.net added a ${news.type} record to DNS zone ${news.zoneId} without an id`,
              });
            }
            return toAttrs(news.zoneId, news.type, { ...created, Id: created.Id });
          }

          // Sync the settings against what the record has now. The update
          // answers nothing, so read the record back.
          if (inSync(observed, news)) return toAttrs(news.zoneId, news.type, observed);
          yield* update({ zoneId: news.zoneId, id: observed.Id, ...desired });
          const updated = yield* observe(observed.Id, news);
          return toAttrs(news.zoneId, news.type, updated ?? observed);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ zoneId: output.zoneId, id: output.recordId }).pipe(
            Effect.catchTag(["DnsRecordNotFound", "DnsZoneNotFound"], () => Effect.void),
          );
        }),
      };
    }),
  );

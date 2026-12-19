import type * as core from "@distilled.cloud/bunny/core";
import type { RecordAttributes, RecordProps, RecordType } from "./Record.ts";
import type { ZoneAttributes, ZoneDsRecord } from "./Zone.ts";

/**
 * How `Bunny.DNS.Record`, the zone bindings and the record list map between
 * bunny.net's record model (numeric enums, PascalCase) and Alchemy's (type
 * names, camelCase). Not importable from outside the package.
 */

// bunny.net also lists a `Flatten` type (6); the API refuses to create one
// ("Unknown record type"), so it isn't offered.
export const TYPES: { readonly [K in RecordType]: core.DnsRecordTypes } = {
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

/** A record's type and settings: everything but the zone and name it is added under. */
export type RecordSettings = Omit<RecordProps, "zoneId" | "name">;

const RECORD_TYPES = Object.entries(TYPES) as Array<[RecordType, number]>;

export const MONITOR_TYPES = ["none", "ping", "http", "monitor"] as const;
export const SMART_ROUTING_TYPES = ["none", "latency", "geolocation"] as const;

export const DEFAULT_TTL = 300;

/** The id a `PullZone` or `Script` record links to, if it is one. */
export const linkIdOf = (props: RecordSettings) =>
  props.type === "PullZone"
    ? props.pullZoneId
    : props.type === "Script"
      ? props.scriptId
      : undefined;

export const toAttrs = <Type extends string>(
  zoneId: number,
  type: Type,
  record: core.DnsRecordModel & { Id: number },
) =>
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
  }) satisfies Omit<RecordAttributes, "type"> & { type: Type };

/**
 * The settings `props` asks for, as the update call takes them. A `null`
 * member leaves that setting as it is.
 */
export const desiredOf = (props: RecordSettings) => {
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

/**
 * The type name of a record bunny.net returned. `Flatten` (6) can't be
 * created through the API but may exist on an old zone.
 */
export const typeNameOf = (type: number | undefined): RecordType | "Flatten" =>
  RECORD_TYPES.find(([, value]) => value === type)?.[0] ?? "Flatten";

export const DEFAULT_SOA_EMAIL = "hostmaster@bunny.net";

/** A zone as bunny.net returns it, once its id, domain and nameservers are known to be there. */
export type CompleteZone = core.DnsZoneModel & {
  Id: number;
  Domain: string;
  Nameserver1: string;
  Nameserver2: string;
};

export const toZoneAttrs = (zone: CompleteZone, ds: ZoneDsRecord | undefined) => {
  const dnssec = zone.DnsSecEnabled ?? false;
  return {
    zoneId: zone.Id,
    domain: zone.Domain.toLowerCase(),
    nameservers: [zone.Nameserver1, zone.Nameserver2],
    customNameservers: zone.CustomNameserversEnabled ?? false,
    soaEmail: zone.SoaEmail ?? DEFAULT_SOA_EMAIL,
    nameserversDetected: zone.NameserversDetected ?? false,
    logging: zone.LoggingEnabled ?? false,
    logAnonymization: zone.LoggingIPAnonymizationEnabled ?? true,
    logAnonymizationType: zone.LogAnonymizationType === 1 ? "drop" : "one-digit",
    certificateKeyType: zone.CertificateKeyType === 1 ? "rsa" : "ecdsa",
    dnssec,
    ds: dnssec ? ds : undefined,
  } satisfies ZoneAttributes;
};

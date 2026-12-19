import * as core from "@distilled.cloud/bunny/core";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a DNS zone without the members every zone has. */
export class DnsZoneUnexpectedResponse extends Data.TaggedError("DnsZoneUnexpectedResponse")<{
  readonly message: string;
}> {}

/** How query logs hide the client IP: zero its last digit, or drop it. */
export type ZoneLogAnonymizationType = "one-digit" | "drop";

/** Key type of the certificates bunny.net issues for the zone's hostnames. */
export type ZoneCertificateKeyType = "ecdsa" | "rsa";

export interface ZoneProps {
  /**
   * Domain the zone answers for, e.g. `example.com`. bunny.net takes any
   * domain no other account has added; it serves the zone once the
   * registrar delegates the domain to the zone's `nameservers`.
   *
   * Changing it replaces the zone, and its records are deleted with it.
   */
  domain: string;
  /**
   * Two custom (vanity) nameservers the zone names in its NS and SOA records
   * instead of bunny.net's, e.g. `["ns1.example.com", "ns2.example.com"]`.
   * Point each at bunny.net with your own records.
   * @default ["kiki.bunny.net", "coco.bunny.net"]
   */
  nameservers?: [string, string];
  /**
   * Contact address in the zone's SOA record.
   * @default "hostmaster@bunny.net"
   */
  soaEmail?: string;
  /**
   * Whether DNS queries to the zone are logged.
   * @default false
   */
  logging?: boolean;
  /**
   * Whether query logs anonymise the client IP. bunny.net refuses `false`
   * until the account has accepted its data processing agreement.
   * @default true
   */
  logAnonymization?: boolean;
  /**
   * How query logs anonymise the client IP: `one-digit` zeroes the last
   * octet, `drop` removes the address.
   * @default "one-digit"
   */
  logAnonymizationType?: ZoneLogAnonymizationType;
  /**
   * Key type of the certificates bunny.net issues for the zone's hostnames.
   * @default "ecdsa"
   */
  certificateKeyType?: ZoneCertificateKeyType;
  /**
   * Whether the zone is signed with DNSSEC. When enabled, publish the
   * zone's `ds` record at the registrar to complete the chain of trust.
   * @default false
   */
  dnssec?: boolean;
}

/** The DS record of a DNSSEC-signed zone, to publish at the registrar. */
export interface ZoneDsRecord {
  /** The whole DS record in zone-file form. */
  dsRecord: string;
  /** Digest of the public key. */
  digest: string;
  /** Digest algorithm, e.g. `SHA256 (2)`. */
  digestType: string;
  /** DNSSEC algorithm number, e.g. `13` (ECDSA P-256 with SHA-256). */
  algorithm: number;
  /** The zone's public key, base64. */
  publicKey: string;
  /** Key tag of the public key. */
  keyTag: number;
  /** DNSKEY flags, e.g. `257` (key signing key). */
  flags: number;
}

export interface ZoneAttributes {
  /** Numeric id of the DNS zone. */
  zoneId: number;
  /** Domain the zone answers for, lowercase. */
  domain: string;
  /** The two nameservers to delegate the domain to at the registrar. */
  nameservers: string[];
  /** Whether `nameservers` are custom ones rather than bunny.net's. */
  customNameservers: boolean;
  /** Contact address in the zone's SOA record. */
  soaEmail: string;
  /** Whether bunny.net has seen the domain delegated to its nameservers. */
  nameserversDetected: boolean;
  /** Whether DNS queries to the zone are logged. */
  logging: boolean;
  /** Whether query logs anonymise the client IP. */
  logAnonymization: boolean;
  /** How query logs anonymise the client IP. */
  logAnonymizationType: ZoneLogAnonymizationType;
  /** Key type of the certificates issued for the zone's hostnames. */
  certificateKeyType: ZoneCertificateKeyType;
  /** Whether the zone is signed with DNSSEC. */
  dnssec: boolean;
  /** The DS record to publish at the registrar; set while `dnssec` is on. */
  ds: ZoneDsRecord | undefined;
}

/**
 * Props for {@link Zone.lookup}: find a DNS zone this stack doesn't manage
 * by its domain.
 */
export interface ZoneLookup {
  /** Domain of the zone, exactly as it was added (subdomains don't match). */
  domain: string;
}

export type Zone = Resource<
  "Bunny.DNS.Zone",
  ZoneProps,
  ZoneAttributes,
  never,
  Providers,
  ZoneLookup
>;

/**
 * A bunny.net DNS zone: the authoritative DNS for one domain. Delegate the
 * domain to the zone's `nameservers` at your registrar, then add records
 * with `Bunny.DNS.Record`.
 *
 * The domain is always yours to choose and bunny.net has no tags, so a zone
 * that already exists for the domain, with no prior state, is treated as
 * someone else's until you deploy with `--adopt`.
 * @see https://docs.bunny.net/docs/dns-overview
 *
 * ### Creating a zone
 * **Example:** Zone for a domain
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", {
 *   domain: "example.com",
 * });
 * // delegate the domain to these at the registrar
 * const nameservers = zone.nameservers;
 * ```
 *
 * **Example:** Zone with a record
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", {
 *   domain: "example.com",
 * });
 * const www = yield* Bunny.DNS.Record("Www", {
 *   zoneId: zone.zoneId,
 *   type: "A",
 *   name: "www",
 *   value: "203.0.113.10",
 * });
 * ```
 *
 * ### Custom nameservers
 * **Example:** Vanity nameservers and SOA contact
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", {
 *   domain: "example.com",
 *   nameservers: ["ns1.example.com", "ns2.example.com"],
 *   soaEmail: "hostmaster@example.com",
 * });
 * ```
 *
 * ### DNSSEC
 * **Example:** Sign the zone and read its DS record
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", {
 *   domain: "example.com",
 *   dnssec: true,
 * });
 * // publish at the registrar
 * const ds = zone.ds;
 * ```
 *
 * ### Query logging
 * **Example:** Log queries without client addresses
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", {
 *   domain: "example.com",
 *   logging: true,
 *   logAnonymizationType: "drop",
 * });
 * ```
 *
 * ### Looking up an existing zone
 * `Zone.lookup` references a zone Alchemy doesn't manage. It is read during
 * plan and deploy, never created, updated or deleted.
 *
 * **Example:** Add a record to a zone created in the dashboard
 * ```typescript
 * const zone = Bunny.DNS.Zone.lookup({ domain: "example.com" });
 * const api = yield* Bunny.DNS.Record("Api", {
 *   zoneId: zone.zoneId,
 *   type: "CNAME",
 *   name: "api",
 *   value: "api.example.net",
 * });
 * ```
 *
 * @resource
 * @product Bunny DNS
 */
export const Zone = Resource<Zone>("Bunny.DNS.Zone");

// What a zone gets when it has no custom nameservers. Turning
// `CustomNameserversEnabled` off leaves the custom values in place, so
// reconcile writes these back.
const DEFAULT_NAMESERVERS: [string, string] = ["kiki.bunny.net", "coco.bunny.net"];
const DEFAULT_SOA_EMAIL = "hostmaster@bunny.net";

const dsOf = (ds: core.DnsSecDsRecordModel): ZoneDsRecord | undefined =>
  ds.Enabled && ds.DsRecord
    ? {
        dsRecord: ds.DsRecord,
        digest: ds.Digest ?? "",
        digestType: ds.DigestType ?? "",
        algorithm: ds.Algorithm ?? 0,
        publicKey: ds.PublicKey ?? "",
        keyTag: ds.KeyTag ?? 0,
        flags: ds.Flags ?? 0,
      }
    : undefined;

export const ZoneProvider = () =>
  Provider.effect(
    Zone,
    Effect.gen(function* () {
      const add = yield* core.addDnsZone;
      const get = yield* core.getDnsZone;
      const update = yield* core.updateDnsZone;
      const del = yield* core.deleteDnsZone;
      const resolve = yield* core.resolveDnsZone;
      const enableDnsSec = yield* core.enableDnsZoneDnsSec;
      const disableDnsSec = yield* core.disableDnsZoneDnsSec;

      const toAttrs = Effect.fn(function* (zone: core.DnsZoneModel, ds: ZoneDsRecord | undefined) {
        if (zone.Id === undefined || !zone.Domain || !zone.Nameserver1 || !zone.Nameserver2) {
          return yield* new DnsZoneUnexpectedResponse({
            message: `bunny.net DNS zone "${zone.Domain ?? zone.Id}" is missing its id, domain or nameservers`,
          });
        }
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
      });

      // Lite view: a zone's settings without its records.
      const getZone = (id: number) =>
        get({ id, view: 1 }).pipe(Effect.catchTag("DnsZoneNotFound", () => Effect.undefined));

      const observe = Effect.fn(function* (zoneId: number | undefined, domain: string) {
        if (zoneId !== undefined) {
          const zone = yield* getZone(zoneId);
          if (zone) return zone;
        }
        const found = yield* resolve({ domain }).pipe(
          Effect.catchTag("DnsZoneNotFound", () => Effect.undefined),
        );
        return found?.Id === undefined ? undefined : yield* getZone(found.Id);
      });

      return {
        stables: ["zoneId", "domain"],

        // A zone's only name is its domain, which the user always chooses,
        // and no writable zone field can carry a marker (a marker record
        // would be public DNS). Nothing tells an Alchemy zone from any other
        // on the account, so none is listed; a zone is still deleted with
        // its stack.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.domain.toLowerCase() !== output.domain) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ olds, output }) {
          const domain = output?.domain ?? olds?.domain?.toLowerCase();
          if (domain === undefined) return undefined;
          const zone = yield* observe(output?.zoneId, domain);
          if (!zone) return undefined;
          // The DS record is only returned by the enable call, so it is
          // carried over from the last reconcile.
          const attrs = yield* toAttrs(zone, output?.ds);
          // The domain is user-chosen: a zone found without prior state may
          // belong to someone else.
          return output !== undefined ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ news, output }) {
          const domain = news.domain.toLowerCase();

          // Observe, then ensure. `DnsZoneNameTaken` after a miss is a race
          // with a peer reconcile; read it back.
          const observed = yield* observe(output?.zoneId, domain);
          const zone =
            observed ??
            (yield* add({ Domain: domain }).pipe(
              Effect.catchTag("DnsZoneNameTaken", () => observe(undefined, domain)),
            ));
          if (zone?.Id === undefined) {
            return yield* new DnsZoneUnexpectedResponse({
              message: `bunny.net DNS zone "${domain}" is taken, but this account can't see it`,
            });
          }
          const id = zone.Id;

          // Sync the settings against what the zone has now.
          const [nameserver1, nameserver2] = news.nameservers ?? DEFAULT_NAMESERVERS;
          const desired = {
            CustomNameserversEnabled: news.nameservers !== undefined,
            Nameserver1: nameserver1,
            Nameserver2: nameserver2,
            SoaEmail: news.soaEmail ?? DEFAULT_SOA_EMAIL,
            LoggingEnabled: news.logging ?? false,
            LoggingIPAnonymizationEnabled: news.logAnonymization ?? true,
            LogAnonymizationType: news.logAnonymizationType === "drop" ? 1 : 0,
            CertificateKeyType: news.certificateKeyType === "rsa" ? 1 : 0,
          } as const;
          const inSync =
            (zone.CustomNameserversEnabled ?? false) === desired.CustomNameserversEnabled &&
            zone.Nameserver1 === desired.Nameserver1 &&
            zone.Nameserver2 === desired.Nameserver2 &&
            zone.SoaEmail === desired.SoaEmail &&
            (zone.LoggingEnabled ?? false) === desired.LoggingEnabled &&
            (zone.LoggingIPAnonymizationEnabled ?? true) ===
              desired.LoggingIPAnonymizationEnabled &&
            (zone.LogAnonymizationType ?? 0) === desired.LogAnonymizationType &&
            (zone.CertificateKeyType ?? 0) === desired.CertificateKeyType;
          const synced = inSync ? zone : yield* update({ id, ...desired });

          // DNSSEC has its own calls. Enabling a signed zone again changes
          // nothing and answers the same DS record, which is the only way
          // to read it, so it also runs when the record isn't known yet.
          const dnssec = news.dnssec ?? false;
          const signed = synced.DnsSecEnabled ?? false;
          if (!dnssec) {
            if (signed) yield* disableDnsSec({ id });
            return yield* toAttrs({ ...synced, DnsSecEnabled: false }, undefined);
          }
          if (signed && output?.ds !== undefined) return yield* toAttrs(synced, output.ds);
          const enabled = yield* enableDnsSec({ id });
          return yield* toAttrs({ ...synced, DnsSecEnabled: true }, dsOf(enabled));
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.zoneId }).pipe(
            Effect.catchTag("DnsZoneNotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ domain }) {
          const zone = yield* observe(undefined, domain.toLowerCase());
          return zone ? yield* toAttrs(zone, undefined) : undefined;
        }),
      };
    }),
  );

import * as core from "@distilled.cloud/bunny/core";
import type { DnsRecord, DnsRecordType } from "alchemy/DNS/Adapter";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { DEFAULT_TTL, TYPES } from "./internal.ts";
import { DnsRecordUnexpectedResponse } from "./Record.ts";

/** No DNS zone on the account contains a hostname of a {@link RecordList}. */
export class DnsRecordListZoneNotFound extends Data.TaggedError("DnsRecordListZoneNotFound")<{
  readonly message: string;
}> {}

export interface RecordListProps {
  /**
   * Zone that owns every record: a DNS zone id (`String(zone.zoneId)`) or
   * the zone's domain. When omitted, each record's zone is found from its
   * name by walking up its parent domains, so one list may span several
   * zones.
   */
  zone?: string;
  /**
   * Records to publish, by fully qualified name. Each becomes one record in
   * the zone, next to any record someone else keeps under the same name.
   *
   * bunny.net keeps one TTL for all `A` records of a name, and one for its
   * `AAAA` records, so a `ttl` on one also sets it on the addresses others
   * keep there, and entries of one name that disagree get the shortest.
   */
  records?: DnsRecord[];
  /**
   * Hostnames pointed at {@link target} with a `CNAME`, merged with the
   * hostnames bound through the `{ names }` binding contract (see
   * {@link RecordListBinding}).
   */
  names?: string[];
  /** CNAME target of {@link names} and of bound hostnames. */
  target?: string;
}

/**
 * Binding contract of {@link RecordList}: composites (a site attached to a
 * router) add hostnames pointed at {@link RecordListProps.target} without a
 * circular input prop.
 */
export type RecordListBinding = {
  /** Additional hostnames pointed at the list's `target`. */
  names?: string[];
};

/** One record published by a {@link RecordList}. */
export interface RecordListEntry {
  /** Id of the zone the record is in. */
  zoneId: number;
  /** Id of the record. */
  recordId: number;
  /** Name of the record relative to the zone; empty for the apex. */
  name: string;
  /** Type of the record. */
  type: DnsRecordType;
  /** Value of the record: hostnames lowercase without a trailing dot, text unquoted. */
  value: string;
  /** Time to live, in seconds. */
  ttl: number;
}

export interface RecordListAttributes {
  /** Every record this list publishes. */
  records: RecordListEntry[];
}

export type RecordList = Resource<
  "Bunny.DNS.RecordList",
  RecordListProps,
  RecordListAttributes,
  RecordListBinding,
  Providers
>;

/**
 * A list of bunny.net DNS records whose values usually come from another
 * resource's outputs: a certificate's validation CNAMEs, a platform's
 * ownership TXT, a server's addresses.
 *
 * This is the resource `Bunny.DNS.Adapter()` declares to publish a custom
 * domain's records (see [DNS Adapters](/infrastructure-as-code/dns-adapters)).
 * The list remembers the id of each record it added and only ever changes or
 * deletes those, so it never disturbs a record it did not publish. Records
 * are named by their full hostname, and the zone is found from it.
 *
 * bunny.net flattens a `CNAME` at the zone apex, so an apex hostname may
 * point at another hostname. A record without a `ttl` gets 300 seconds.
 *
 * ### Publishing records
 * **Example:** Point a hostname at an address
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * const records = yield* Bunny.DNS.RecordList("App", {
 *   zone: zone.domain,
 *   records: [{ name: "app.example.com", type: "A", value: "203.0.113.10" }],
 * });
 * ```
 *
 * **Example:** Ownership TXT and a CNAME, zone found from the names
 * ```typescript
 * const records = yield* Bunny.DNS.RecordList("Verification", {
 *   records: [
 *     { name: "_verify.example.com", type: "TXT", value: "token-123", ttl: 60 },
 *     { name: "www.example.com", type: "CNAME", value: "target.example.net" },
 *   ],
 * });
 * ```
 *
 * ### Pointing hostnames at one target
 * **Example:** A CNAME per hostname
 * ```typescript
 * const aliases = yield* Bunny.DNS.RecordList("Aliases", {
 *   zone: "example.com",
 *   names: ["example.com", "www.example.com"],
 *   target: "site.b-cdn.net",
 * });
 * ```
 *
 * **Example:** Add a hostname from another construct
 * ```typescript
 * yield* aliases.bind`Docs`({ names: ["docs.example.com"] });
 * ```
 *
 * @resource
 * @product Bunny DNS
 */
export const RecordList = Resource<RecordList>("Bunny.DNS.RecordList");

const normalizeName = (name: string) => name.replace(/\.$/, "").toLowerCase();

/** bunny.net stores a TXT value as it is given, quotes included. */
const normalizeValue = (type: DnsRecordType, value: string) =>
  type === "TXT"
    ? value.replace(/^"(.*)"$/s, "$1")
    : type === "CNAME"
      ? normalizeName(value)
      : value;

/** A record the list wants, before it has an id. */
type Wanted = Omit<RecordListEntry, "recordId">;

const keyOf = (entry: Wanted) => `${entry.zoneId}|${entry.name}|${entry.type}|${entry.value}`;

/** A zone with the members the list reads. */
interface LiveZone {
  id: number;
  domain: string;
  records: core.DnsRecordModel[];
}

export const RecordListProvider = () =>
  Provider.effect(
    RecordList,
    Effect.gen(function* () {
      const getZone = yield* core.getDnsZone;
      const resolveZone = yield* core.resolveDnsZone;
      const add = yield* core.addDnsRecord;
      const update = yield* core.updateDnsRecord;
      const del = yield* core.deleteDnsRecord;

      /** The zone with its records, or `undefined` when it is gone. */
      const zoneById = (id: number) =>
        getZone({ id }).pipe(
          Effect.map((zone): LiveZone => ({
            id,
            domain: normalizeName(zone.Domain ?? ""),
            records: zone.Records ?? [],
          })),
          Effect.catchTag("DnsZoneNotFound", () => Effect.undefined),
        );

      const zoneIdByDomain = (domain: string) =>
        resolveZone({ domain }).pipe(
          Effect.map((zone) => zone.Id),
          Effect.catchTag("DnsZoneNotFound", () => Effect.undefined),
        );

      /**
       * The zone that holds `hostname`: the pinned one, else the zone of the
       * longest parent domain the account has. bunny.net resolves a domain
       * only to the zone added under exactly that name.
       */
      const findZone = Effect.fn(function* (pinned: string | undefined, hostname: string) {
        const labels = hostname.split(".");
        const candidates =
          pinned === undefined
            ? labels.slice(0, -1).map((_, i) => labels.slice(i).join("."))
            : [normalizeName(pinned)];
        for (const candidate of candidates) {
          const id = /^\d+$/.test(candidate) ? Number(candidate) : yield* zoneIdByDomain(candidate);
          const zone = id === undefined ? undefined : yield* zoneById(id);
          if (zone !== undefined) return zone;
        }
        return yield* new DnsRecordListZoneNotFound({
          message:
            pinned === undefined
              ? `No bunny.net DNS zone contains "${hostname}": create the zone first or pass "zone".`
              : `bunny.net DNS zone "${pinned}" was not found.`,
        });
      });

      const remove = (entry: RecordListEntry) =>
        del({ zoneId: entry.zoneId, id: entry.recordId }).pipe(
          Effect.catchTag(["DnsRecordNotFound", "DnsZoneNotFound"], () => Effect.void),
        );

      return {
        // No `diff`: every change converges in place.

        // The list's records have no name of their own to recognise, and
        // they are deleted with their zone, so there is nothing to list.
        list: () => Effect.succeed([]),

        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const zones = new Map<number, LiveZone | undefined>();
          const present: RecordListEntry[] = [];
          for (const entry of output.records) {
            if (!zones.has(entry.zoneId)) zones.set(entry.zoneId, yield* zoneById(entry.zoneId));
            const live = zones.get(entry.zoneId)?.records;
            if (live?.some((record) => record.Id === entry.recordId)) present.push(entry);
          }
          return { records: present };
        }),

        reconcile: Effect.fn(function* ({ news, output, session, bindings }) {
          const bound = (bindings as ReadonlyArray<ResourceBinding<RecordListBinding>>).flatMap(
            (binding) => binding.data?.names ?? [],
          );
          const target = news.target;
          const aliases =
            target === undefined
              ? []
              : [...new Set([...(news.names ?? []), ...bound])].map((name): DnsRecord => ({
                  name,
                  type: "CNAME",
                  value: target,
                }));

          // Observe: the zone of each hostname, with the records it has now.
          const zoneOf = new Map<string, LiveZone>();
          const wanted = new Map<string, Wanted>();
          for (const record of [...(news.records ?? []), ...aliases]) {
            const hostname = normalizeName(record.name);
            let zone = zoneOf.get(hostname);
            if (zone === undefined) {
              zone = yield* findZone(news.zone, hostname);
              zoneOf.set(hostname, zone);
            }
            const entry: Wanted = {
              zoneId: zone.id,
              name: hostname === zone.domain ? "" : hostname.slice(0, -(zone.domain.length + 1)),
              type: record.type,
              value: normalizeValue(record.type, record.value),
              ttl: record.ttl ?? DEFAULT_TTL,
            };
            wanted.set(keyOf(entry), entry);
          }
          // bunny.net keeps one TTL for all `A` records of a name, and one for
          // its `AAAA` records: a record added next to others takes theirs,
          // and an update changes them all. Entries that disagree settle on
          // the shortest. Records of the other types each have their own.
          const setOf = (entry: Wanted) =>
            entry.type === "A" || entry.type === "AAAA"
              ? `${entry.zoneId}|${entry.name}|${entry.type}`
              : keyOf(entry);
          const ttls = new Map<string, number>();
          for (const entry of wanted.values()) {
            ttls.set(setOf(entry), Math.min(entry.ttl, ttls.get(setOf(entry)) ?? entry.ttl));
          }
          const live = new Map([...zoneOf.values()].map((zone) => [zone.id, zone.records]));
          const previous = new Map((output?.records ?? []).map((entry) => [keyOf(entry), entry]));

          // Ensure and sync each wanted record: the one this list published
          // before if the zone still has it, else one with the same type,
          // name and value (an add whose state was lost), else a new one.
          // bunny.net allows duplicates, so each live record is claimed once.
          const claimed = new Set<number>();
          const retimed = new Set<string>();
          const records: RecordListEntry[] = [];
          for (const [key, wantedEntry] of wanted) {
            const entry = { ...wantedEntry, ttl: ttls.get(setOf(wantedEntry)) ?? wantedEntry.ttl };
            const candidates = (live.get(entry.zoneId) ?? []).filter(
              (record) =>
                record.Id !== undefined &&
                !claimed.has(record.Id) &&
                record.Type === TYPES[entry.type] &&
                normalizeName(record.Name ?? "") === entry.name &&
                normalizeValue(entry.type, record.Value ?? "") === entry.value,
            );
            const request = {
              zoneId: entry.zoneId,
              Type: TYPES[entry.type],
              Value: entry.value,
              Ttl: entry.ttl,
            };
            const observed =
              candidates.find((record) => record.Id === previous.get(key)?.recordId) ??
              candidates[0] ??
              (yield* add({ ...request, Name: entry.name }));
            if (observed.Id === undefined) {
              return yield* new DnsRecordUnexpectedResponse({
                message: `bunny.net added ${entry.type} "${entry.name}" to DNS zone ${entry.zoneId} without an id`,
              });
            }
            claimed.add(observed.Id);
            // One update sets the TTL of every address record of the name.
            if (observed.Ttl !== entry.ttl && !retimed.has(setOf(entry))) {
              yield* update({ ...request, id: observed.Id });
              retimed.add(setOf(entry));
            }
            records.push({ ...entry, recordId: observed.Id });
          }

          // Delete what the list published before and no longer wants.
          const kept = new Set(records.map((entry) => entry.recordId));
          yield* Effect.forEach(
            (output?.records ?? []).filter((entry) => !kept.has(entry.recordId)),
            remove,
            { discard: true },
          );
          yield* session.note(`${records.length} record(s)`);
          return { records };
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* Effect.forEach(output.records, remove, { discard: true });
        }),
      };
    }),
  );

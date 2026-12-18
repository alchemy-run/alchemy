import * as dns from "@distilled.cloud/azure/dns";
import type { DnsRecord, DnsRecordType } from "alchemy/DNS/Adapter";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import {
  collectAll,
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  resourceGroupOf,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { sameArm } from "./Common.ts";

/** TTL of a record set this list creates when no record names one (Azure's default). */
const DEFAULT_TTL = 3600;

/** DNS splits TXT data into character strings of at most 255 bytes. */
const TXT_CHUNK = 255;

const RECORD_SET_CONCURRENCY = 4;

export class RecordListInvalidProps extends Data.TaggedError("Azure.Dns.RecordListInvalidProps")<{
  readonly message: string;
}> {}

export interface RecordListProps {
  /**
   * DNS zone that owns every record, e.g. `example.com`. When omitted,
   * each record's zone is the most specific zone in the subscription whose
   * name contains the record's name, so one list may span several zones.
   */
  zone?: string;
  /**
   * Resource group of {@link zone}. When omitted, the zone is found by
   * name across the subscription.
   */
  resourceGroup?: string;
  /**
   * Records to publish. Each value is added to its name's record set next
   * to values published by anyone else (the record set is created when
   * missing). A `CNAME` record set holds one value, so a different value
   * already there is replaced.
   */
  records?: DnsRecord[];
  /**
   * Hostnames pointed at {@link target} with a `CNAME`, merged with
   * hostnames bound through the `{ names }` binding contract (see
   * {@link RecordListBinding}).
   */
  names?: string[];
  /** CNAME target of {@link names} and bound hostnames. */
  target?: string;
}

/**
 * Binding contract of {@link RecordList}: composites (e.g. a site attached
 * to an `AWS.Website.Router`) add hostnames pointed at
 * {@link RecordListProps.target} without a circular input prop.
 */
export type RecordListBinding = {
  /** Additional hostnames pointed at the list's `target`. */
  names?: string[];
};

/** One record published by a {@link RecordList}. */
export interface RecordListEntry {
  /** Resource group of the zone the record lives in. */
  resourceGroup: string;
  /** Name of the zone the record lives in. */
  zone: string;
  /** Record set name relative to the zone (`@` for the apex). */
  name: string;
  /** Record type. */
  type: DnsRecordType;
  /** Normalized value (TXT joined, hostnames lowercase without a trailing dot). */
  value: string;
}

export interface RecordListAttributes {
  /** Subscription the records live in. */
  subscriptionId: string;
  /** Every record this list currently publishes. */
  records: RecordListEntry[];
}

export type RecordList = Resource<
  "Azure.Dns.RecordList",
  RecordListProps,
  RecordListAttributes,
  RecordListBinding,
  Providers
>;

/**
 * An explicit list of Azure DNS records whose values are typically computed
 * from another resource's outputs: certificate validation CNAMEs, a
 * platform's ownership TXT, a server's addresses.
 *
 * This is the resource an `Azure.Dns.Adapter()` declares for `domain.dns`
 * record publication (see
 * [DNS Adapters](/infrastructure-as-code/dns-adapters)). Values are added
 * to (and on removal, removed from) their name's record set, so a list
 * never disturbs values it did not publish. Use {@link RecordSet} instead
 * to own a whole record set.
 *
 * ### Publishing Records
 * **Example:** Point a hostname at a server
 * ```typescript
 * yield* Azure.Dns.RecordList("App", {
 *   zone: "example.com",
 *   records: [{ name: "app.example.com", type: "A", value: "203.0.113.10" }],
 * });
 * ```
 *
 * **Example:** Add a TXT value beside existing ones
 * ```typescript
 * // Other TXT values at example.com (SPF, other verifications) stay.
 * yield* Azure.Dns.RecordList("Verification", {
 *   zone: "example.com",
 *   resourceGroup: "dns",
 *   records: [{ name: "example.com", type: "TXT", value: "site-verification=abc123" }],
 * });
 * ```
 *
 * ### Inferring the Zone
 * **Example:** One list across several zones
 * ```typescript
 * // With `zone` omitted, each record goes to the most specific zone in the
 * // subscription that contains its name.
 * yield* Azure.Dns.RecordList("Records", {
 *   records: [
 *     { name: "www.example.com", type: "CNAME", value: "web.example.net" },
 *     { name: "api.example.org", type: "A", value: "203.0.113.20" },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const RecordList = Resource<RecordList>("Azure.Dns.RecordList");

const normalizeName = (name: string) => name.replace(/\.$/, "").toLowerCase();

const normalizeValue = (type: DnsRecordType, value: string) =>
  type === "TXT" ? value : normalizeName(value);

const keyOf = (entry: RecordListEntry) =>
  `${entry.resourceGroup}|${entry.zone}|${entry.name}|${entry.type}|${entry.value}`.toLowerCase();

const setKeyOf = (entry: Omit<RecordListEntry, "value">) =>
  `${entry.resourceGroup}|${entry.zone}|${entry.name}|${entry.type}`.toLowerCase();

interface ZoneInfo {
  readonly resourceGroup: string;
  readonly name: string;
}

const relativeName = (hostname: string, zone: string) =>
  hostname === zone ? "@" : hostname.slice(0, -(zone.length + 1));

/** Values of an observed record set, normalized. */
const observedValues = (type: DnsRecordType, properties: dns.RecordSetProperties | undefined) => {
  switch (type) {
    case "A":
      return (properties?.ARecords ?? []).flatMap((r) =>
        r.ipv4Address === undefined ? [] : [r.ipv4Address],
      );
    case "AAAA":
      return (properties?.AAAARecords ?? []).flatMap((r) =>
        r.ipv6Address === undefined ? [] : [r.ipv6Address.toLowerCase()],
      );
    case "CNAME":
      return properties?.CNAMERecord?.cname === undefined
        ? []
        : [normalizeName(properties.CNAMERecord.cname)];
    case "TXT":
      return (properties?.TXTRecords ?? []).map((r) => (r.value ?? []).join(""));
  }
};

const chunkTxt = (value: string) => {
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += TXT_CHUNK) chunks.push(value.slice(i, i + TXT_CHUNK));
  return chunks.length === 0 ? [""] : chunks;
};

const recordsBody = (type: DnsRecordType, values: string[]): Partial<dns.RecordSetProperties> => {
  switch (type) {
    case "A":
      return { ARecords: values.map((ipv4Address) => ({ ipv4Address })) };
    case "AAAA":
      return { AAAARecords: values.map((ipv6Address) => ({ ipv6Address })) };
    case "CNAME":
      return { CNAMERecord: { cname: values[0] } };
    case "TXT":
      return { TXTRecords: values.map((value) => ({ value: chunkTxt(value) })) };
  }
};

const getRecordSet = (subscriptionId: string, entry: Omit<RecordListEntry, "value">) =>
  orUndefinedIfNotFound(
    dns.GetRecordSet({
      subscriptionId,
      resourceGroupName: entry.resourceGroup,
      zoneName: entry.zone,
      recordType: entry.type,
      relativeRecordSetName: entry.name,
    }),
  );

const groupBy = (entries: RecordListEntry[]) => {
  const groups = new Map<string, RecordListEntry[]>();
  for (const entry of entries) {
    const key = setKeyOf(entry);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return groups;
};

/**
 * Converge one record set from its live state: add the desired values that
 * are missing and remove the values this list published before but no
 * longer lists. A `CNAME` holds one value, so a differing live value is
 * replaced. The record set's TTL and metadata are kept.
 */
const syncRecordSet = (
  subscriptionId: string,
  desired: RecordListEntry[],
  previous: RecordListEntry[],
  ttl: number | undefined,
) =>
  Effect.gen(function* () {
    const sample = desired[0] ?? previous[0]!;
    const { type } = sample;
    const current = yield* getRecordSet(subscriptionId, sample);
    const live = observedValues(type, current?.properties);
    const wanted = [...new Set(desired.map((entry) => entry.value))];
    const stale = new Set(
      previous.map((entry) => entry.value).filter((value) => !wanted.includes(value)),
    );
    const kept =
      type === "CNAME" && wanted.length > 0 ? [] : live.filter((value) => !stale.has(value));
    const next = [...kept, ...wanted.filter((value) => !kept.includes(value))];
    const target = {
      subscriptionId,
      resourceGroupName: sample.resourceGroup,
      zoneName: sample.zone,
      recordType: type,
      relativeRecordSetName: sample.name,
    };

    if (next.length === 0) {
      if (current !== undefined) yield* ignoreNotFound(dns.DeleteRecordSet(target));
      return;
    }
    const nextTtl = ttl ?? current?.properties?.TTL ?? DEFAULT_TTL;
    const unchanged =
      current !== undefined &&
      (current.properties?.TTL ?? DEFAULT_TTL) === nextTtl &&
      live.length === next.length &&
      next.every((value) => live.includes(value));
    if (unchanged) return;
    yield* dns.RecordSetsCreateOrUpdate({
      ...target,
      properties: {
        TTL: nextTtl,
        ...(current?.properties?.metadata === undefined
          ? {}
          : { metadata: current.properties.metadata as Record<string, string> }),
        ...recordsBody(type, next),
      },
    });
  });

export const RecordListProvider = () =>
  Provider.succeed(RecordList, {
    // No `diff`: every change converges in place.
    read: Effect.fn(function* ({ output }) {
      if (output === undefined) return undefined;
      const present = yield* Effect.forEach(
        groupBy(output.records).values(),
        (entries) =>
          getRecordSet(output.subscriptionId, entries[0]!).pipe(
            Effect.map((recordSet) => {
              const live = observedValues(entries[0]!.type, recordSet?.properties);
              return entries.filter((entry) => live.includes(entry.value));
            }),
          ),
        { concurrency: RECORD_SET_CONCURRENCY },
      );
      return { subscriptionId: output.subscriptionId, records: present.flat() };
    }),

    reconcile: Effect.fn(function* ({ news, output, session, bindings }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Network");
      const bound = (bindings as ReadonlyArray<ResourceBinding<RecordListBinding>>).flatMap(
        (binding) => binding.data?.names ?? [],
      );
      const aliases =
        news.target === undefined
          ? []
          : [...new Set([...(news.names ?? []), ...bound])].map((name): DnsRecord => ({
              name,
              type: "CNAME",
              value: news.target!,
            }));
      const records = [...(news.records ?? []), ...aliases];

      // Every zone in the subscription, listed once, unless the zone is
      // pinned together with its resource group.
      const pinned = news.zone === undefined ? undefined : normalizeName(news.zone);
      const zones: ZoneInfo[] =
        pinned !== undefined && news.resourceGroup !== undefined
          ? [{ resourceGroup: news.resourceGroup, name: pinned }]
          : records.length === 0
            ? []
            : (yield* collectAll(dns.ListZones, { subscriptionId })).value.flatMap((zone) => {
                const resourceGroup = resourceGroupOf(zone.id);
                return resourceGroup === undefined || zone.name === undefined
                  ? []
                  : [{ resourceGroup, name: normalizeName(zone.name) }];
              });
      const candidates = zones.filter(
        (zone) =>
          (pinned === undefined || sameArm(zone.name, pinned)) &&
          (news.resourceGroup === undefined || sameArm(zone.resourceGroup, news.resourceGroup)),
      );
      if (pinned !== undefined && records.length > 0 && candidates.length === 0) {
        return yield* new RecordListInvalidProps({
          message: `Azure DNS zone "${pinned}" was not found in subscription "${subscriptionId}".`,
        });
      }

      const desiredByKey = new Map<string, RecordListEntry>();
      const ttls = new Map<string, number>();
      for (const record of records) {
        const hostname = normalizeName(record.name);
        // The most specific zone containing the hostname.
        const zone = candidates
          .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
          .sort((a, b) => b.name.length - a.name.length)[0];
        if (zone === undefined) {
          return yield* new RecordListInvalidProps({
            message:
              pinned === undefined
                ? `No Azure DNS zone in subscription "${subscriptionId}" contains "${hostname}". ` +
                  `Create the zone first or pass "zone" explicitly.`
                : `"${hostname}" is not inside Azure DNS zone "${pinned}".`,
          });
        }
        if (record.type === "CNAME" && hostname === zone.name) {
          return yield* new RecordListInvalidProps({
            message:
              `Azure DNS cannot publish a CNAME at the zone apex "${hostname}". ` +
              "Point the apex at an address target, or use a DNS host that flattens CNAMEs (Cloudflare).",
          });
        }
        const entry: RecordListEntry = {
          resourceGroup: zone.resourceGroup,
          zone: zone.name,
          name: relativeName(hostname, zone.name),
          type: record.type,
          value: normalizeValue(record.type, record.value),
        };
        desiredByKey.set(keyOf(entry), entry);
        if (record.ttl !== undefined) ttls.set(setKeyOf(entry), record.ttl);
      }

      const desired = [...desiredByKey.values()];
      const desiredGroups = groupBy(desired);
      // A list that moved subscriptions can't reach its old records; drop them.
      const previousGroups = groupBy(
        output?.subscriptionId === subscriptionId ? output.records : [],
      );
      yield* Effect.forEach(
        new Set([...desiredGroups.keys(), ...previousGroups.keys()]),
        (key) =>
          syncRecordSet(
            subscriptionId,
            desiredGroups.get(key) ?? [],
            previousGroups.get(key) ?? [],
            ttls.get(key),
          ),
        { concurrency: RECORD_SET_CONCURRENCY, discard: true },
      );
      yield* session.note(`${desired.length} record(s)`);
      return { subscriptionId, records: desired };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* Effect.forEach(
        groupBy(output.records).values(),
        (previous) =>
          // A zone that is already gone took its records with it.
          syncRecordSet(output.subscriptionId, [], previous, undefined),
        { concurrency: RECORD_SET_CONCURRENCY, discard: true },
      );
    }),
  });

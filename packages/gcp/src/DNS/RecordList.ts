import * as dns from "@distilled.cloud/gcp/dns_v1";
import type { DnsRecord, DnsRecordType } from "alchemy/DNS/Adapter";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { GcpEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";

/** TTL of a record set this list creates when no record names one. */
const DEFAULT_TTL = 300;

/** Cloud DNS splits TXT data into character strings of at most 255 bytes. */
const TXT_CHUNK = 255;

const RRSET_CONCURRENCY = 4;

export class RecordListInvalidProps extends Data.TaggedError("GCP.DNS.RecordListInvalidProps")<{
  readonly message: string;
}> {}

export interface RecordListProps {
  /**
   * Managed zone that owns every record: a zone name or numeric id. When
   * omitted, each record's zone is the most specific public managed zone
   * in the project whose DNS name contains the record's name, so one list
   * may span several zones.
   */
  zone?: string;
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
  /** Name of the managed zone the record lives in. */
  zone: string;
  /** Fully qualified record name, lowercase, without a trailing dot. */
  name: string;
  /** Record type. */
  type: DnsRecordType;
  /** Normalized value (TXT unquoted, hostnames without a trailing dot). */
  value: string;
}

export interface RecordListAttributes {
  /** Project the records live in. */
  project: string;
  /** Every record this list currently publishes. */
  records: RecordListEntry[];
}

export type RecordList = Resource<
  "GCP.DNS.RecordList",
  RecordListProps,
  RecordListAttributes,
  RecordListBinding,
  Providers
>;

/**
 * An explicit list of Cloud DNS records whose values are typically computed
 * from another resource's outputs: certificate validation CNAMEs, a
 * platform's ownership TXT, a server's addresses.
 *
 * This is the resource a `GCP.DNS.Adapter()` declares for `domain.dns`
 * record publication (see
 * [DNS Adapters](/infrastructure-as-code/dns-adapters)). Values are added
 * to (and on removal, removed from) their name's record set, so a list
 * never disturbs values it did not publish. Use
 * {@link ResourceRecordSet} instead to own a whole record set.
 *
 * ### Publishing Records
 * **Example:** Point a hostname at a server
 * ```typescript
 * yield* GCP.DNS.RecordList("App", {
 *   zone: "example-com",
 *   records: [{ name: "app.example.com", type: "A", value: "203.0.113.10" }],
 * });
 * ```
 *
 * **Example:** Add a TXT value beside existing ones
 * ```typescript
 * // Other TXT values at example.com (SPF, other verifications) stay.
 * yield* GCP.DNS.RecordList("Verification", {
 *   records: [{ name: "example.com", type: "TXT", value: "site-verification=abc123" }],
 * });
 * ```
 *
 * ### Inferring the Zone
 * **Example:** One list across several zones
 * ```typescript
 * // With `zone` omitted, each record goes to the most specific public
 * // managed zone containing its name.
 * yield* GCP.DNS.RecordList("Records", {
 *   records: [
 *     { name: "www.example.com", type: "CNAME", value: "web.example.net" },
 *     { name: "api.example.org", type: "A", value: "203.0.113.20" },
 *   ],
 * });
 * ```
 *
 * @resource
 * @category DNS
 */
export const RecordList = Resource<RecordList>("GCP.DNS.RecordList");

const normalizeName = (name: string) => name.replace(/\.$/, "").toLowerCase();

/** `"a" "b"` → `ab`: Cloud DNS returns TXT data as quoted character strings. */
const fromTxtWire = (value: string) => {
  const strings = [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) =>
    match[1]!.replace(/\\(.)/g, "$1"),
  );
  return strings.length === 0 ? value : strings.join("");
};

const toTxtWire = (value: string) => {
  const escaped = (chunk: string) => `"${chunk.replace(/(["\\])/g, "\\$1")}"`;
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += TXT_CHUNK) chunks.push(value.slice(i, i + TXT_CHUNK));
  return chunks.length === 0 ? '""' : chunks.map(escaped).join(" ");
};

const normalizeValue = (type: DnsRecordType, value: string) =>
  type === "TXT" ? fromTxtWire(value) : normalizeName(value);

const toWire = (type: DnsRecordType, value: string) =>
  type === "TXT" ? toTxtWire(value) : type === "CNAME" ? `${value}.` : value;

const keyOf = (entry: RecordListEntry) =>
  `${entry.zone}|${entry.name}|${entry.type}|${entry.value}`;

interface ZoneInfo {
  readonly name: string;
  readonly dnsName: string;
}

const getZone = (project: string, zone: string) =>
  dns.getManagedZones({ project, managedZone: zone }).pipe(
    Effect.map((found): ZoneInfo | undefined =>
      found.name === undefined || found.dnsName === undefined
        ? undefined
        : { name: found.name, dnsName: normalizeName(found.dnsName) },
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** The public managed zone whose DNS name is exactly `domain`, if any. */
const findPublicZone = (project: string, domain: string) =>
  dns.listManagedZones({ project, dnsName: `${domain}.` }).pipe(
    Effect.map(({ managedZones }) => {
      const zone = (managedZones ?? []).find(
        (z) => (z.visibility ?? "public") === "public" && z.name !== undefined,
      );
      return zone === undefined ? undefined : { name: zone.name!, dnsName: domain };
    }),
  );

/**
 * The zone that owns `hostname`: the pinned zone, else the most specific
 * public managed zone whose DNS name contains it.
 */
const resolveZone = (project: string, pinned: string | undefined, hostname: string) =>
  Effect.gen(function* () {
    if (pinned !== undefined) {
      const zone = yield* getZone(project, pinned);
      if (zone === undefined) {
        return yield* new RecordListInvalidProps({
          message: `Cloud DNS managed zone "${pinned}" was not found in project "${project}".`,
        });
      }
      if (hostname !== zone.dnsName && !hostname.endsWith(`.${zone.dnsName}`)) {
        return yield* new RecordListInvalidProps({
          message: `"${hostname}" is not inside managed zone "${zone.name}" (${zone.dnsName}).`,
        });
      }
      return zone;
    }
    const labels = hostname.split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const zone = yield* findPublicZone(project, labels.slice(i).join("."));
      if (zone !== undefined) return zone;
    }
    return yield* new RecordListInvalidProps({
      message:
        `No public Cloud DNS managed zone in project "${project}" contains "${hostname}". ` +
        `Create the zone first or pass "zone" explicitly.`,
    });
  });

const getRrset = (project: string, entry: Omit<RecordListEntry, "value">) =>
  dns
    .getResourceRecordSets({
      project,
      managedZone: entry.zone,
      name: `${entry.name}.`,
      type: entry.type,
    })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const liveValues = (record: dns.ResourceRecordSet | undefined, type: DnsRecordType) =>
  (record?.rrdatas ?? []).map((value) => normalizeValue(type, value));

const groupBy = (entries: RecordListEntry[]) => {
  const groups = new Map<string, RecordListEntry[]>();
  for (const entry of entries) {
    const key = `${entry.zone}|${entry.name}|${entry.type}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return groups;
};

/**
 * Converge one record set from its live state: add the desired values that
 * are missing and remove the values this list published before but no
 * longer lists. A `CNAME` holds one value, so a differing live value is
 * replaced. A concurrent writer (`Conflict`) re-reads and tries again.
 */
const syncRrset = (
  project: string,
  desired: RecordListEntry[],
  previous: RecordListEntry[],
  ttl: number | undefined,
) =>
  Effect.gen(function* () {
    const sample = desired[0] ?? previous[0]!;
    const { type } = sample;
    const current = yield* getRrset(project, sample);
    const live = liveValues(current, type);
    const wanted = [...new Set(desired.map((entry) => entry.value))];
    const stale = new Set(
      previous.map((entry) => entry.value).filter((value) => !wanted.includes(value)),
    );
    const kept =
      type === "CNAME" && wanted.length > 0 ? [] : live.filter((value) => !stale.has(value));
    const next = [...kept, ...wanted.filter((value) => !kept.includes(value))];
    const name = `${sample.name}.`;
    const target = { project, managedZone: sample.zone, name, type };

    if (next.length === 0) {
      if (current === undefined) return;
      yield* dns
        .deleteResourceRecordSets(target)
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
      return;
    }
    const nextTtl = ttl ?? current?.ttl ?? DEFAULT_TTL;
    const body = { name, type, ttl: nextTtl, rrdatas: next.map((v) => toWire(type, v)) };
    if (current === undefined) {
      yield* dns.createResourceRecordSets({ ...body, project, managedZone: sample.zone });
      return;
    }
    const unchanged =
      (current.ttl ?? DEFAULT_TTL) === nextTtl &&
      live.length === next.length &&
      next.every((value) => live.includes(value));
    if (unchanged) return;
    yield* dns.patchResourceRecordSets({ ...body, ...target });
  }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Conflict",
      times: 5,
      schedule: Schedule.exponential(Duration.millis(500)),
    }),
  );

export const RecordListProvider = () =>
  Provider.succeed(RecordList, {
    // No `diff`: every change converges in place.
    read: Effect.fn(function* ({ output }) {
      if (output === undefined) return undefined;
      const present = yield* Effect.forEach(
        groupBy(output.records).values(),
        (entries) =>
          getRrset(output.project, entries[0]!).pipe(
            Effect.map((record) => {
              const live = liveValues(record, entries[0]!.type);
              return entries.filter((entry) => live.includes(entry.value));
            }),
          ),
        { concurrency: RRSET_CONCURRENCY },
      );
      return { project: output.project, records: present.flat() };
    }),

    reconcile: Effect.fn(function* ({ news, output, session, bindings }) {
      const { project } = yield* GcpEnvironment.current;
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

      const zones = new Map<string, ZoneInfo>();
      const desiredByKey = new Map<string, RecordListEntry>();
      const ttls = new Map<string, number>();
      for (const record of [...(news.records ?? []), ...aliases]) {
        const hostname = normalizeName(record.name);
        let zone = zones.get(hostname);
        if (zone === undefined) {
          zone = yield* resolveZone(project, news.zone, hostname);
          zones.set(hostname, zone);
        }
        if (record.type === "CNAME" && hostname === zone.dnsName) {
          return yield* new RecordListInvalidProps({
            message:
              `Cloud DNS cannot publish a CNAME at the zone apex "${hostname}". ` +
              "Point the apex at an address target, or use a DNS host that flattens CNAMEs (Cloudflare).",
          });
        }
        const entry: RecordListEntry = {
          zone: zone.name,
          name: hostname,
          type: record.type,
          value: normalizeValue(record.type, record.value),
        };
        desiredByKey.set(keyOf(entry), entry);
        if (record.ttl !== undefined) {
          ttls.set(`${entry.zone}|${entry.name}|${entry.type}`, record.ttl);
        }
      }

      const desired = [...desiredByKey.values()];
      const desiredGroups = groupBy(desired);
      // A list that moved projects can't reach its old records; drop them.
      const previousGroups = groupBy(output?.project === project ? output.records : []);
      yield* Effect.forEach(
        new Set([...desiredGroups.keys(), ...previousGroups.keys()]),
        (key) =>
          syncRrset(
            project,
            desiredGroups.get(key) ?? [],
            previousGroups.get(key) ?? [],
            ttls.get(key),
          ),
        { concurrency: RRSET_CONCURRENCY, discard: true },
      );
      yield* session.note(`${desired.length} record(s)`);
      return { project, records: desired };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* Effect.forEach(
        groupBy(output.records).values(),
        (previous) =>
          syncRrset(output.project, [], previous, undefined).pipe(
            // The zone is already gone, and its records with it.
            Effect.catchTag("NotFound", () => Effect.void),
          ),
        { concurrency: RRSET_CONCURRENCY, discard: true },
      );
    }),
  });

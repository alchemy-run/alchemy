import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as DNS from "alchemy/DNS/Adapter";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:dns", "live"];

// The test account owns no domain. bunny.net takes a zone for any domain no
// other account has added, so each case uses a made-up one, the same on
// every run and distinct per user.
const domainOf = (stage: string, label: string) =>
  `${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${label}-alchemy-bunny.dev`;

const OURS = "alchemy-recordlist=ours";
const FOREIGN = "alchemy-recordlist=foreign";

const TYPE_NAMES: Record<number, string> = { 0: "A", 1: "AAAA", 2: "CNAME", 3: "TXT" };

/** The zone's records as sorted `name type value ttl` lines, read from bunny.net. */
const liveRecords = (zoneId: number) =>
  core
    .getDnsZone({ id: zoneId })
    .pipe(
      Effect.map((zone) =>
        (zone.Records ?? [])
          .map(
            (record) =>
              `${record.Name || "@"} ${TYPE_NAMES[record.Type ?? -1]} ${record.Value} ${record.Ttl}`,
          )
          .sort(),
      ),
    );

const waitUntilZoneGone = (id: number) =>
  core.getDnsZone({ id, view: 1 }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("DnsZoneNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "a record list publishes, converges, and removes only its own records",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "recordlist");
      const zone = Bunny.DNS.Zone("Zone", { domain });

      const { zoneId } = yield* stack.deploy(zone);

      // Someone else's TXT record at a name the list also publishes to.
      yield* core.addDnsRecord({ zoneId, Type: 3, Name: "txt", Value: FOREIGN, Ttl: 300 });

      // Zone omitted: each record's zone is found from its name.
      const first = Effect.gen(function* () {
        yield* zone;
        return yield* Bunny.DNS.RecordList("Records", {
          records: [
            { name: `cname.${domain}`, type: "CNAME", value: "Target-1.example.net." },
            { name: `txt.${domain}`, type: "TXT", value: `"${OURS}"` },
            { name: `a.${domain}.`, type: "A", value: "203.0.113.10" },
            { name: `a.${domain}`, type: "A", value: "203.0.113.11", ttl: 60 },
            { name: `v6.${domain}`, type: "AAAA", value: "2001:db8::10" },
          ],
          // bunny.net flattens a CNAME at the apex.
          names: [domain],
          target: "apex-target.example.net",
        });
      });
      const created = yield* stack.deploy(first);
      expect(created.records).toHaveLength(6);
      expect(created.records.every((record) => record.zoneId === zoneId)).toBe(true);
      expect(yield* liveRecords(zoneId)).toEqual(
        [
          "@ CNAME apex-target.example.net 300",
          // Address records of a name share one TTL: the shortest asked for.
          "a A 203.0.113.10 60",
          "a A 203.0.113.11 60",
          "cname CNAME target-1.example.net 300",
          `txt TXT ${FOREIGN} 300`,
          `txt TXT ${OURS} 300`,
          "v6 AAAA 2001:db8::10 300",
        ].sort(),
      );

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(first);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // Change the CNAME target and a TTL, drop an address and the apex
      // alias, add a record, and pin the zone by its domain.
      const second = Effect.gen(function* () {
        yield* zone;
        return yield* Bunny.DNS.RecordList("Records", {
          zone: domain,
          records: [
            { name: `cname.${domain}`, type: "CNAME", value: "target-2.example.net" },
            { name: `txt.${domain}`, type: "TXT", value: OURS, ttl: 120 },
            { name: `a.${domain}`, type: "A", value: "203.0.113.10" },
            { name: `v6.${domain}`, type: "AAAA", value: "2001:db8::10" },
            { name: `added.${domain}`, type: "TXT", value: OURS },
          ],
        });
      });
      const idOf = (records: typeof created.records, name: string) =>
        records.find((record) => record.name === name)?.recordId;
      // One of the list's records disappears behind its back.
      yield* core.deleteDnsRecord({ zoneId, id: idOf(created.records, "v6") ?? 0 });
      const updated = yield* stack.deploy(second);
      expect(yield* liveRecords(zoneId)).toEqual(
        [
          "a A 203.0.113.10 300",
          `added TXT ${OURS} 300`,
          "cname CNAME target-2.example.net 300",
          `txt TXT ${FOREIGN} 300`,
          `txt TXT ${OURS} 120`,
          "v6 AAAA 2001:db8::10 300",
        ].sort(),
      );
      // A TTL change keeps the record, a new value is a new record, and the
      // record deleted out-of-band was added again.
      expect(idOf(updated.records, "txt")).toBe(idOf(created.records, "txt"));
      expect(idOf(updated.records, "a")).toBe(idOf(created.records, "a"));
      expect(idOf(updated.records, "cname")).not.toBe(idOf(created.records, "cname"));
      expect(idOf(updated.records, "v6")).not.toBe(idOf(created.records, "v6"));

      // Remove the list (the zone stays): only its own records go.
      yield* stack.deploy(zone);
      expect(yield* liveRecords(zoneId)).toEqual([`txt TXT ${FOREIGN} 300`]);

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a record list fails when no zone contains a hostname",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "recordlist-missing");
      const error = yield* stack
        .deploy(
          Bunny.DNS.RecordList("Records", {
            records: [{ name: `www.${domain}`, type: "A", value: "203.0.113.10" }],
          }),
        )
        .pipe(Effect.flip);
      expect(String(error)).toContain(`No bunny.net DNS zone contains "www.${domain}"`);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "Bunny.DNS.Adapter() publishes aliases, an alias set and records",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "adapter");

      const program = (options: { withRecords: boolean }) =>
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          if (options.withRecords) {
            // The zone is a resource of the same stack.
            const dns = yield* DNS.resolve(Bunny.DNS.Adapter({ zone }));
            yield* dns.alias("Www", {
              name: `www.${domain}`,
              target: { hostname: "site.example.net" },
            });
            yield* dns.alias("Origin", {
              name: `origin.${domain}`,
              target: { ipv4: ["203.0.113.10"], ipv6: ["2001:db8::10"] },
            });
            const set = yield* dns.aliasSet("Sites", {
              names: [domain],
              target: { hostname: "router.example.net" },
            });
            yield* set.bind`Docs`({ names: [`docs.${domain}`] });
            yield* dns.records("Verification", {
              records: [{ name: `_verify.${domain}`, type: "TXT", value: "token-123", ttl: 60 }],
              retain: true,
            });
          }
          return { zoneId: zone.zoneId };
        });

      const { zoneId } = yield* stack.deploy(program({ withRecords: true }));
      expect(yield* liveRecords(zoneId)).toEqual(
        [
          "@ CNAME router.example.net 300",
          "_verify TXT token-123 60",
          "docs CNAME router.example.net 300",
          "origin A 203.0.113.10 300",
          "origin AAAA 2001:db8::10 300",
          "www CNAME site.example.net 300",
        ].sort(),
      );

      // Without the adapter's resources, only the retained records stay.
      yield* stack.deploy(program({ withRecords: false }));
      expect(yield* liveRecords(zoneId)).toEqual(["_verify TXT token-123 60"]);

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

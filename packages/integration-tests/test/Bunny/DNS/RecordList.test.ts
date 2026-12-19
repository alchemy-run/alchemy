import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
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
      // The plan names the records the update deletes from the zone: a new
      // value is a new record, so the old CNAME is among them.
      const dropPlan = yield* stack.plan(second);
      const dropNode = dropPlan.resources.Records;
      expect(dropNode?.action).toEqual("update");
      expect(dropNode?.action === "update" ? dropNode.deletes : undefined).toEqual([
        { name: `CNAME cname.${domain}`, type: "Bunny.DNS.Record" },
        { name: `A a.${domain}`, type: "Bunny.DNS.Record" },
        { name: `CNAME ${domain}`, type: "Bunny.DNS.Record" },
      ]);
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
  "a record list moves a record to another zone and spans both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const one = domainOf(stack.stage, "recordlist-one");
      const two = domainOf(stack.stage, "recordlist-two");

      const zones = Effect.gen(function* () {
        const first = yield* Bunny.DNS.Zone("One", { domain: one });
        const second = yield* Bunny.DNS.Zone("Two", { domain: two });
        return { one: first.zoneId, two: second.zoneId };
      });
      const program = (names: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const ids = yield* zones;
          const list = yield* Bunny.DNS.RecordList("Records", {
            records: names.map((name) => ({ name, type: "TXT" as const, value: OURS })),
          });
          return { ...ids, records: list.records };
        });

      // The list finds each zone by name, so the zones exist first.
      yield* stack.deploy(zones);
      const created = yield* stack.deploy(program([`moved.${one}`, `kept.${one}`]));
      expect(created.records.map((record) => record.zoneId)).toEqual([created.one, created.one]);
      expect(yield* liveRecords(created.one)).toEqual(
        [`kept TXT ${OURS} 300`, `moved TXT ${OURS} 300`].sort(),
      );
      expect(yield* liveRecords(created.two)).toEqual([]);

      // The same record under the other zone's domain: it leaves the first
      // zone and appears in the second, and the list itself is not replaced.
      const moved = yield* stack.deploy(program([`moved.${two}`, `kept.${one}`]));
      expect(moved.one).toEqual(created.one);
      expect(yield* liveRecords(created.one)).toEqual([`kept TXT ${OURS} 300`]);
      expect(yield* liveRecords(created.two)).toEqual([`moved TXT ${OURS} 300`]);
      expect(moved.records.map((record) => record.zoneId).sort()).toEqual(
        [created.one, created.two].sort(),
      );
      const keptId = (records: typeof created.records) =>
        records.find((record) => record.name === "kept")?.recordId;
      expect(keptId(moved.records)).toBe(keptId(created.records));

      const plan = yield* stack.plan(program([`moved.${two}`, `kept.${one}`]));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
        "noop",
        "noop",
        "noop",
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(created.one)).toEqual("gone");
      expect(yield* waitUntilZoneGone(created.two)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

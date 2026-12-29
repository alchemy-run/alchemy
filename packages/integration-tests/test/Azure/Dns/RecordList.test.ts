import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as dns from "@distilled.cloud/azure/dns";
import * as Effect from "effect/Effect";
import { getZone, logLevel, subscriptionId, tags, untilGone } from "./helpers.ts";

const { test } = Test.make({ providers: Azure.providers() });

const OURS = "alchemy-recordlist=ours";
const FOREIGN = "alchemy-recordlist=foreign";
// Longer than one 255-byte TXT character string, like a DKIM key.
const LONG = `v=DKIM1; k=rsa; p=${"A".repeat(400)}`;

// The zone name is generated from the stack, stage, and logical id —
// deterministic across runs.
const zone = Effect.gen(function* () {
  const group = yield* Azure.Resources.ResourceGroup("Group", { location: "eastus" });
  return yield* Azure.Dns.Zone("Zone", { resourceGroup: group.resourceGroupName });
});

/** Live values of `(name, type)`: TXT strings joined, hostnames without a trailing dot, sorted. */
const liveValues = (resourceGroup: string, zoneName: string, name: string, type: string) =>
  Effect.flatMap(subscriptionId, (subscriptionId) =>
    dns.GetRecordSet({
      subscriptionId,
      resourceGroupName: resourceGroup,
      zoneName,
      recordType: type,
      relativeRecordSetName: name,
    }),
  ).pipe(
    Effect.map(({ properties: p }) =>
      [
        ...(p?.ARecords ?? []).map((r) => r.ipv4Address ?? ""),
        ...(p?.AAAARecords ?? []).map((r) => r.ipv6Address ?? ""),
        ...(p?.CNAMERecord?.cname === undefined ? [] : [p.CNAMERecord.cname.replace(/\.$/, "")]),
        ...(p?.TXTRecords ?? []).map((r) => (r.value ?? []).join("")),
      ].sort(),
    ),
    Effect.catchTag(["ResourceNotFound", "NotFound"], () => Effect.succeed([] as string[])),
  );

test.provider(
  "publishes, converges, and removes only its own values",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { zoneName, resourceGroup } = yield* stack.deploy(zone);
      const values = (name: string, type: string) =>
        liveValues(resourceGroup, zoneName, name, type);

      // Someone else's TXT value, with metadata, at a name the list also publishes to.
      yield* dns.RecordSetsCreateOrUpdate({
        subscriptionId: yield* subscriptionId,
        resourceGroupName: resourceGroup,
        zoneName,
        recordType: "TXT",
        relativeRecordSetName: "txt",
        properties: {
          TTL: 600,
          metadata: { owner: "foreign" },
          TXTRecords: [{ value: [FOREIGN] }],
        },
      });

      // Zone omitted: each record's zone is inferred from its name.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          yield* zone;
          return yield* Azure.Dns.RecordList("Records", {
            records: [
              { name: `cname.${zoneName}`, type: "CNAME", value: "target-1.example.net" },
              { name: `txt.${zoneName}`, type: "TXT", value: OURS },
              { name: `txt.${zoneName}`, type: "TXT", value: LONG },
              { name: `a.${zoneName}`, type: "A", value: "203.0.113.10" },
              { name: `a.${zoneName}`, type: "A", value: "203.0.113.11", ttl: 60 },
            ],
          });
        }),
      );
      expect(created.records).toHaveLength(5);
      expect(created.records.every((r) => r.zone === zoneName)).toBe(true);
      expect(yield* values("cname", "CNAME")).toEqual(["target-1.example.net"]);
      expect(yield* values("txt", "TXT")).toEqual([FOREIGN, LONG, OURS].sort());
      expect(yield* values("a", "A")).toEqual(["203.0.113.10", "203.0.113.11"]);
      const [aSet, txtSet] = yield* Effect.all([
        Effect.flatMap(subscriptionId, (subscriptionId) =>
          dns.GetRecordSet({
            subscriptionId,
            resourceGroupName: resourceGroup,
            zoneName,
            recordType: "A",
            relativeRecordSetName: "a",
          }),
        ),
        Effect.flatMap(subscriptionId, (subscriptionId) =>
          dns.GetRecordSet({
            subscriptionId,
            resourceGroupName: resourceGroup,
            zoneName,
            recordType: "TXT",
            relativeRecordSetName: "txt",
          }),
        ),
      ]);
      expect(aSet.properties?.TTL).toEqual(60);
      // The foreign record set keeps its TTL and metadata.
      expect(txtSet.properties?.TTL).toEqual(600);
      expect(txtSet.properties?.metadata).toEqual({ owner: "foreign" });

      // Change the CNAME target, drop an address and the long TXT, add a
      // record (zone and resource group pinned).
      const next = Effect.gen(function* () {
        yield* zone;
        return yield* Azure.Dns.RecordList("Records", {
          zone: zoneName,
          resourceGroup,
          records: [
            { name: `cname.${zoneName}`, type: "CNAME", value: "target-2.example.net" },
            { name: `txt.${zoneName}`, type: "TXT", value: OURS },
            { name: `a.${zoneName}`, type: "A", value: "203.0.113.10" },
            { name: `added.${zoneName}`, type: "TXT", value: OURS },
          ],
        });
      });
      yield* stack.deploy(next);
      expect(yield* values("cname", "CNAME")).toEqual(["target-2.example.net"]);
      expect(yield* values("a", "A")).toEqual(["203.0.113.10"]);
      expect(yield* values("added", "TXT")).toEqual([OURS]);
      expect(yield* values("txt", "TXT")).toEqual([FOREIGN, OURS]);

      // An unchanged redeploy plans no update.
      expect((yield* stack.plan(next)).resources.Records?.action).toEqual("noop");

      // Remove the list (the zone stays): only its own values go.
      yield* stack.deploy(zone);
      expect(yield* values("cname", "CNAME")).toEqual([]);
      expect(yield* values("a", "A")).toEqual([]);
      expect(yield* values("added", "TXT")).toEqual([]);
      expect(yield* values("txt", "TXT")).toEqual([FOREIGN]);

      yield* stack.destroy();
      expect(yield* untilGone(getZone(resourceGroup, zoneName))).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 300_000 },
);

test.provider(
  "refuses a CNAME at the zone apex",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { zoneName, resourceGroup } = yield* stack.deploy(zone);

      const failure = yield* stack
        .deploy(
          Effect.gen(function* () {
            yield* zone;
            return yield* Azure.Dns.RecordList("Apex", {
              records: [{ name: zoneName, type: "CNAME", value: "target.example.net" }],
            });
          }),
        )
        .pipe(Effect.flip);
      expect(failure._tag).toEqual("Azure.Dns.RecordListInvalidProps");
      expect(String((failure as { message?: string }).message)).toContain("zone apex");

      yield* stack.destroy();
      expect(yield* untilGone(getZone(resourceGroup, zoneName))).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 300_000 },
);

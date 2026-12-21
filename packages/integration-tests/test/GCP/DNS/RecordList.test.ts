import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as dns from "@distilled.cloud/gcp/dns_v1";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const OURS = "alchemy-recordlist=ours";
const FOREIGN = "alchemy-recordlist=foreign";
// Longer than one 255-byte TXT character string, like a DKIM key.
const LONG = `v=DKIM1; k=rsa; p=${"A".repeat(400)}`;

// The zone name and DNS name are generated from the stack, stage, and
// logical id — deterministic across runs.
const zone = GCP.DNS.ManagedZone("Zone", { forceDestroy: true });

/** Live values of `(name, type)`: TXT character strings joined, no trailing dots, sorted. */
const liveValues = (project: string, managedZone: string, name: string, type: string) =>
  dns.getResourceRecordSets({ project, managedZone, name: `${name}.`, type }).pipe(
    Effect.map((record) =>
      (record.rrdatas ?? [])
        .map((value) =>
          type === "TXT"
            ? [...value.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("")
            : value.replace(/\.$/, ""),
        )
        .sort(),
    ),
    Effect.catchTag("NotFound", () => Effect.succeed([] as string[])),
  );

const waitUntilZoneGone = (project: string, managedZone: string) =>
  dns.getManagedZones({ project, managedZone }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "publishes, converges, and removes only its own values",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { zoneName, dnsName, project } = yield* stack.deploy(zone);
      const domain = dnsName.replace(/\.$/, "");
      const cnameName = `cname.${domain}`;
      const txtName = `txt.${domain}`;
      const aName = `a.${domain}`;
      const addedName = `added.${domain}`;
      const values = (name: string, type: string) => liveValues(project, zoneName, name, type);

      // Someone else's TXT value at a name the list also publishes to.
      yield* dns.createResourceRecordSets({
        project,
        managedZone: zoneName,
        name: `${txtName}.`,
        type: "TXT",
        ttl: 300,
        rrdatas: [`"${FOREIGN}"`],
      });

      // Zone omitted: each record's zone is inferred from its name.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          yield* zone;
          return yield* GCP.DNS.RecordList("Records", {
            records: [
              { name: cnameName, type: "CNAME", value: "target-1.example.net" },
              { name: txtName, type: "TXT", value: OURS },
              { name: txtName, type: "TXT", value: LONG },
              { name: aName, type: "A", value: "203.0.113.10" },
              { name: aName, type: "A", value: "203.0.113.11", ttl: 60 },
            ],
          });
        }),
      );
      expect(created.records).toHaveLength(5);
      expect(created.records.every((r) => r.zone === zoneName)).toBe(true);
      expect(yield* values(cnameName, "CNAME")).toEqual(["target-1.example.net"]);
      expect(yield* values(txtName, "TXT")).toEqual([FOREIGN, LONG, OURS].sort());
      expect(yield* values(aName, "A")).toEqual(["203.0.113.10", "203.0.113.11"]);
      const aSet = yield* dns.getResourceRecordSets({
        project,
        managedZone: zoneName,
        name: `${aName}.`,
        type: "A",
      });
      expect(aSet.ttl).toEqual(60);

      // Change the CNAME target, drop an address and the long TXT, add a
      // record (zone pinned by name).
      yield* stack.deploy(
        Effect.gen(function* () {
          yield* zone;
          return yield* GCP.DNS.RecordList("Records", {
            zone: zoneName,
            records: [
              { name: cnameName, type: "CNAME", value: "target-2.example.net" },
              { name: txtName, type: "TXT", value: OURS },
              { name: aName, type: "A", value: "203.0.113.10" },
              { name: addedName, type: "TXT", value: OURS },
            ],
          });
        }),
      );
      expect(yield* values(cnameName, "CNAME")).toEqual(["target-2.example.net"]);
      expect(yield* values(aName, "A")).toEqual(["203.0.113.10"]);
      expect(yield* values(addedName, "TXT")).toEqual([OURS]);
      expect(yield* values(txtName, "TXT")).toEqual([FOREIGN, OURS]);

      // An unchanged redeploy plans no update.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          yield* zone;
          return yield* GCP.DNS.RecordList("Records", {
            zone: zoneName,
            records: [
              { name: cnameName, type: "CNAME", value: "target-2.example.net" },
              { name: txtName, type: "TXT", value: OURS },
              { name: aName, type: "A", value: "203.0.113.10" },
              { name: addedName, type: "TXT", value: OURS },
            ],
          });
        }),
      );
      expect(plan.resources.Records?.action).toEqual("noop");

      // Remove the list (the zone stays): only its own values go.
      yield* stack.deploy(zone);
      expect(yield* values(cnameName, "CNAME")).toEqual([]);
      expect(yield* values(aName, "A")).toEqual([]);
      expect(yield* values(addedName, "TXT")).toEqual([]);
      expect(yield* values(txtName, "TXT")).toEqual([FOREIGN]);

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(project, zoneName)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:gcp", "provider:gcp:dns", "live"],
    timeout: 120_000,
  },
);

test.provider(
  "refuses a CNAME at the zone apex",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { zoneName, dnsName, project } = yield* stack.deploy(zone);

      const failure = yield* stack
        .deploy(
          Effect.gen(function* () {
            yield* zone;
            return yield* GCP.DNS.RecordList("Apex", {
              records: [{ name: dnsName, type: "CNAME", value: "target.example.net" }],
            });
          }),
        )
        .pipe(Effect.flip);
      expect(failure._tag).toEqual("GCP.DNS.RecordListInvalidProps");
      expect(String((failure as { message?: string }).message)).toContain("zone apex");

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(project, zoneName)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:gcp", "provider:gcp:dns", "live"],
    timeout: 120_000,
  },
);

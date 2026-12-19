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

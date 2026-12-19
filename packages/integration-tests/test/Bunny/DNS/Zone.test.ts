import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:dns", "live"];

// The test account owns no domain. bunny.net takes a zone for any domain no
// other account has added, so each case uses a made-up one, the same on
// every run and distinct per user.
const domainOf = (stage: string, label: string) =>
  `${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${label}-alchemy-bunny.dev`;

const waitUntilGone = (id: number) =>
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
  "create, update, and delete a DNS zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "zone");

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Zone", { domain });
        }),
      );
      expect(created.zoneId).toEqual(expect.any(Number));
      expect(created.domain).toEqual(domain);
      expect(created.nameservers).toEqual(["kiki.bunny.net", "coco.bunny.net"]);
      expect(created.customNameservers).toEqual(false);
      expect(created.soaEmail).toEqual("hostmaster@bunny.net");
      expect(created.logging).toEqual(false);
      expect(created.dnssec).toEqual(false);
      expect(created.ds).toBeUndefined();

      const fetched = yield* core.getDnsZone({ id: created.zoneId });
      expect(fetched.Domain).toEqual(domain);
      expect(fetched.DnsSecEnabled).toEqual(false);

      // Every mutable setting changes in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Zone", {
            domain,
            nameservers: [`ns1.${domain}`, `ns2.${domain}`],
            soaEmail: `hostmaster@${domain}`,
            logging: true,
            logAnonymization: false,
            logAnonymizationType: "drop",
            certificateKeyType: "rsa",
            dnssec: true,
          });
        }),
      );
      expect(updated.zoneId).toEqual(created.zoneId);
      expect(updated.nameservers).toEqual([`ns1.${domain}`, `ns2.${domain}`]);
      expect(updated.customNameservers).toEqual(true);
      expect(updated.soaEmail).toEqual(`hostmaster@${domain}`);
      expect(updated.logging).toEqual(true);
      expect(updated.logAnonymization).toEqual(false);
      expect(updated.logAnonymizationType).toEqual("drop");
      expect(updated.certificateKeyType).toEqual("rsa");
      expect(updated.dnssec).toEqual(true);
      expect(updated.ds?.dsRecord).toContain(`${domain}. 3600 IN DS ${updated.ds?.keyTag} `);
      expect(updated.ds?.algorithm).toEqual(13);

      const refetched = yield* core.getDnsZone({ id: created.zoneId });
      expect(refetched.CustomNameserversEnabled).toEqual(true);
      expect(refetched.Nameserver1).toEqual(`ns1.${domain}`);
      expect(refetched.Nameserver2).toEqual(`ns2.${domain}`);
      expect(refetched.SoaEmail).toEqual(`hostmaster@${domain}`);
      expect(refetched.LoggingEnabled).toEqual(true);
      expect(refetched.LoggingIPAnonymizationEnabled).toEqual(false);
      expect(refetched.LogAnonymizationType).toEqual(1);
      expect(refetched.CertificateKeyType).toEqual(1);
      expect(refetched.DnsSecEnabled).toEqual(true);

      // An unchanged redeploy plans nothing and keeps the DS record.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Zone", {
            domain,
            nameservers: [`ns1.${domain}`, `ns2.${domain}`],
            soaEmail: `hostmaster@${domain}`,
            logging: true,
            logAnonymization: false,
            logAnonymizationType: "drop",
            certificateKeyType: "rsa",
            dnssec: true,
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // Clearing the props restores the defaults.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Zone", { domain });
        }),
      );
      expect(cleared.zoneId).toEqual(created.zoneId);
      expect(cleared.nameservers).toEqual(["kiki.bunny.net", "coco.bunny.net"]);
      expect(cleared.customNameservers).toEqual(false);
      expect(cleared.soaEmail).toEqual("hostmaster@bunny.net");
      expect(cleared.logging).toEqual(false);
      expect(cleared.logAnonymization).toEqual(true);
      expect(cleared.logAnonymizationType).toEqual("one-digit");
      expect(cleared.certificateKeyType).toEqual("ecdsa");
      expect(cleared.dnssec).toEqual(false);
      expect(cleared.ds).toBeUndefined();

      const reset = yield* core.getDnsZone({ id: created.zoneId });
      expect(reset.CustomNameserversEnabled).toEqual(false);
      expect(reset.Nameserver1).toEqual("kiki.bunny.net");
      expect(reset.DnsSecEnabled).toEqual(false);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the domain changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Moved", { domain: domainOf(stack.stage, "before") });
        }),
      );
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Moved", { domain: domainOf(stack.stage, "after") });
        }),
      );
      expect(second.zoneId).not.toEqual(first.zoneId);
      expect(second.domain).toEqual(domainOf(stack.stage, "after"));
      expect(yield* waitUntilGone(first.zoneId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a zone that already exists is adopted only on request",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "foreign");

      // A zone this stack didn't create. A run interrupted before the
      // adopting deploy leaves it behind, so take over one that is there.
      const foreign = yield* core
        .addDnsZone({ Domain: domain })
        .pipe(Effect.catchTag("DnsZoneNameTaken", () => core.resolveDnsZone({ domain })));

      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* Bunny.DNS.Zone("Foreign", { domain });
          }),
        )
        .pipe(Effect.result);
      expect(Result.isFailure(refused)).toEqual(true);
      const untouched = yield* core.getDnsZone({ id: foreign.Id ?? 0, view: 1 });
      expect(untouched.Domain).toEqual(domain);

      // A lookup references the zone without managing it: a record can be
      // added to it, and removing the record leaves the zone.
      const record = yield* stack.deploy(
        Effect.gen(function* () {
          const found = Bunny.DNS.Zone.lookup({ domain });
          return yield* Bunny.DNS.Record("ViaLookup", {
            zoneId: found.zoneId,
            type: "TXT",
            name: "lookup",
            value: "found",
          });
        }),
      );
      expect(record.zoneId).toEqual(foreign.Id);
      const withRecord = yield* core.getDnsZone({ id: record.zoneId });
      expect(withRecord.Records?.map((item) => item.Id)).toEqual([record.recordId]);

      // Adopting takes the zone over, and syncs it to the props.
      const adopted = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Foreign", { domain, logging: true }).pipe(adopt(true));
        }),
      );
      expect(adopted.zoneId).toEqual(foreign.Id);
      expect(adopted.logging).toEqual(true);
      const taken = yield* core.getDnsZone({ id: adopted.zoneId });
      expect(taken.LoggingEnabled).toEqual(true);
      expect(taken.Records).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(adopted.zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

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

/** The zone's record with this id, read from bunny.net. */
const recordOf = (zoneId: number, recordId: number) =>
  core
    .getDnsZone({ id: zoneId })
    .pipe(Effect.map((zone) => zone.Records?.find((record) => record.Id === recordId)));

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

const waitUntilRecordGone = (zoneId: number, recordId: number) =>
  recordOf(zoneId, recordId).pipe(
    Effect.map((record) => (record ? ("found" as const) : ("gone" as const))),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a DNS record",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "record");

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          return yield* Bunny.DNS.Record("Www", {
            zoneId: zone.zoneId,
            type: "A",
            name: "www",
            value: "192.0.2.1",
          });
        }),
      );
      expect(created.recordId).toEqual(expect.any(Number));
      expect(created.type).toEqual("A");
      expect(created.name).toEqual("www");
      expect(created.value).toEqual("192.0.2.1");
      expect(created.ttl).toEqual(300);
      expect(created.disabled).toEqual(false);
      expect(created.comment).toBeUndefined();

      const fetched = yield* recordOf(created.zoneId, created.recordId);
      expect(fetched?.Type).toEqual(0);
      expect(fetched?.Name).toEqual("www");
      expect(fetched?.Value).toEqual("192.0.2.1");
      expect(fetched?.Ttl).toEqual(300);

      // Every mutable setting changes in place.
      const changed = {
        type: "A",
        name: "www",
        value: "192.0.2.2",
        ttl: 60,
        weight: 50,
        disabled: true,
        comment: "managed by alchemy",
        monitorType: "ping",
        smartRoutingType: "geolocation",
        geolocationLatitude: 46.05,
        geolocationLongitude: 14.5,
        autoSslIssuance: false,
      } as const;
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          return yield* Bunny.DNS.Record("Www", { zoneId: zone.zoneId, ...changed });
        }),
      );
      expect(updated.recordId).toEqual(created.recordId);
      expect(updated.value).toEqual("192.0.2.2");
      expect(updated.ttl).toEqual(60);
      expect(updated.weight).toEqual(50);
      expect(updated.disabled).toEqual(true);
      expect(updated.comment).toEqual("managed by alchemy");
      expect(updated.monitorType).toEqual("ping");
      expect(updated.smartRoutingType).toEqual("geolocation");
      expect(updated.autoSslIssuance).toEqual(false);

      const refetched = yield* recordOf(created.zoneId, created.recordId);
      expect(refetched?.Value).toEqual("192.0.2.2");
      expect(refetched?.Ttl).toEqual(60);
      expect(refetched?.Weight).toEqual(50);
      expect(refetched?.Disabled).toEqual(true);
      expect(refetched?.Comment).toEqual("managed by alchemy");
      expect(refetched?.MonitorType).toEqual(1);
      expect(refetched?.SmartRoutingType).toEqual(2);
      expect(refetched?.GeolocationLatitude).toEqual(46.05);
      expect(refetched?.GeolocationLongitude).toEqual(14.5);
      expect(refetched?.AutoSslIssuance).toEqual(false);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          return yield* Bunny.DNS.Record("Www", { zoneId: zone.zoneId, ...changed });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // Latency routing replaces the location with a region.
      const latency = yield* stack.deploy(
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          return yield* Bunny.DNS.Record("Www", {
            zoneId: zone.zoneId,
            type: "A",
            name: "www",
            value: "192.0.2.2",
            smartRoutingType: "latency",
            latencyZone: "DE",
          });
        }),
      );
      expect(latency.recordId).toEqual(created.recordId);
      expect(latency.smartRoutingType).toEqual("latency");
      expect(latency.latencyZone).toEqual("DE");

      // Clearing the props restores the defaults.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          return yield* Bunny.DNS.Record("Www", {
            zoneId: zone.zoneId,
            type: "A",
            name: "www",
            value: "192.0.2.2",
          });
        }),
      );
      expect(cleared.recordId).toEqual(created.recordId);
      expect(cleared.ttl).toEqual(300);
      expect(cleared.weight).toEqual(0);
      expect(cleared.disabled).toEqual(false);
      expect(cleared.comment).toBeUndefined();
      expect(cleared.monitorType).toEqual("none");
      expect(cleared.smartRoutingType).toEqual("none");
      expect(cleared.autoSslIssuance).toEqual(true);

      const reset = yield* recordOf(created.zoneId, created.recordId);
      expect(reset?.Ttl).toEqual(300);
      expect(reset?.Disabled).toEqual(false);
      expect(reset?.Comment ?? "").toEqual("");
      expect(reset?.SmartRoutingType).toEqual(0);

      // Removing the record from the stack deletes it and keeps the zone.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.DNS.Zone("Zone", { domain });
        }),
      );
      expect(yield* waitUntilRecordGone(created.zoneId, created.recordId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(created.zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "records with type-specific fields",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "types");

      const program = (step: "first" | "second") =>
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          const zoneId = zone.zoneId;
          const first = step === "first";
          const mx = yield* Bunny.DNS.Record("Mx", {
            zoneId,
            type: "MX",
            value: "mail.example.net",
            priority: first ? 10 : 20,
          });
          const srv = yield* Bunny.DNS.Record("Srv", {
            zoneId,
            type: "SRV",
            name: "_sip._tcp",
            value: "sip.example.net",
            priority: first ? 1 : 2,
            weight: first ? 5 : 6,
            port: first ? 5060 : 5061,
          });
          const caa = yield* Bunny.DNS.Record("Caa", {
            zoneId,
            type: "CAA",
            value: "letsencrypt.org",
            flags: first ? 0 : 128,
            tag: first ? "issue" : "issuewild",
          });
          const txt = yield* Bunny.DNS.Record("Txt", {
            zoneId,
            type: "TXT",
            name: "_verify",
            value: first ? "token=one" : "token=two",
          });
          const cname = yield* Bunny.DNS.Record("Cname", {
            zoneId,
            type: "CNAME",
            name: "alias",
            value: first ? "one.example.net" : "two.example.net",
          });
          return {
            zoneId,
            mx: mx.recordId,
            srv: srv.recordId,
            caa: caa.recordId,
            txt: txt.recordId,
            cname: cname.recordId,
          };
        });

      const created = yield* stack.deploy(program("first"));
      const before = yield* core.getDnsZone({ id: created.zoneId });
      const pick = (zone: core.DnsZoneModel, id: number) =>
        zone.Records?.find((record) => record.Id === id);
      expect(before.Records?.length).toEqual(5);
      expect(pick(before, created.mx)).toMatchObject({ Type: 4, Name: "", Priority: 10 });
      expect(pick(before, created.srv)).toMatchObject({
        Type: 8,
        Name: "_sip._tcp",
        Priority: 1,
        Weight: 5,
        Port: 5060,
      });
      expect(pick(before, created.caa)).toMatchObject({ Type: 9, Flags: 0, Tag: "issue" });
      expect(pick(before, created.txt)).toMatchObject({ Type: 3, Value: "token=one" });
      expect(pick(before, created.cname)).toMatchObject({ Type: 2, Value: "one.example.net" });

      const updated = yield* stack.deploy(program("second"));
      expect(updated).toEqual(created);
      const after = yield* core.getDnsZone({ id: created.zoneId });
      expect(after.Records?.length).toEqual(5);
      expect(pick(after, created.mx)).toMatchObject({ Priority: 20 });
      expect(pick(after, created.srv)).toMatchObject({ Priority: 2, Weight: 6, Port: 5061 });
      expect(pick(after, created.caa)).toMatchObject({ Flags: 128, Tag: "issuewild" });
      expect(pick(after, created.txt)).toMatchObject({ Value: "token=two" });
      expect(pick(after, created.cname)).toMatchObject({ Value: "two.example.net" });

      const plan = yield* stack.plan(program("second"));
      expect(new Set(Object.values(plan.resources).map((node) => node.action))).toEqual(
        new Set(["noop"]),
      );

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(created.zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the name or type changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage, "replace");

      const program = (props: { type: "A" | "TXT"; name: string; value: string }) =>
        Effect.gen(function* () {
          const zone = yield* Bunny.DNS.Zone("Zone", { domain });
          return yield* Bunny.DNS.Record("Moving", { zoneId: zone.zoneId, ...props });
        });

      const first = yield* stack.deploy(program({ type: "A", name: "one", value: "192.0.2.1" }));

      const renamed = yield* stack.deploy(program({ type: "A", name: "two", value: "192.0.2.1" }));
      expect(renamed.zoneId).toEqual(first.zoneId);
      expect(renamed.recordId).not.toEqual(first.recordId);
      expect(renamed.name).toEqual("two");
      expect(yield* waitUntilRecordGone(first.zoneId, first.recordId)).toEqual("gone");

      const retyped = yield* stack.deploy(program({ type: "TXT", name: "two", value: "hello" }));
      expect(retyped.recordId).not.toEqual(renamed.recordId);
      expect(retyped.type).toEqual("TXT");
      expect(yield* waitUntilRecordGone(first.zoneId, renamed.recordId)).toEqual("gone");
      const fetched = yield* recordOf(first.zoneId, retyped.recordId);
      expect(fetched).toMatchObject({ Type: 3, Name: "two", Value: "hello" });

      yield* stack.destroy();
      expect(yield* waitUntilZoneGone(first.zoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

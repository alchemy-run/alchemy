import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import DnsReaderWorker from "./fixtures/reader.ts";
import DnsWriterWorker from "./fixtures/writer.ts";
import { BoundZone, OtherZone } from "./fixtures/zones.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyDnsBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const reader = yield* DnsReaderWorker;
    const writer = yield* DnsWriterWorker;
    const zone = yield* BoundZone;
    const other = yield* OtherZone;
    return {
      reader: reader.url.as<string>(),
      writer: writer.url.as<string>(),
      zoneId: zone.zoneId,
      domain: zone.domain,
      otherZoneId: other.zoneId,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
const call = (
  worker: "reader" | "writer",
  route: string,
  params: Record<string, string | number> = {},
) =>
  Effect.gen(function* () {
    const urls = yield* stack;
    const query = new URLSearchParams(
      Object.entries(params).map(([key, value]) => [key, String(value)]),
    ).toString();
    return yield* HttpClient.get(`${urls[worker]}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

/** The bound zone's records, read from bunny.net with the deployer's key. */
const liveRecords = Effect.gen(function* () {
  const { zoneId } = yield* stack;
  const zone = yield* core.getDnsZone({ id: zoneId });
  return zone.Records ?? [];
});

const liveRecord = (recordId: number) =>
  Effect.map(liveRecords, (records) => records.find((record) => record.Id === recordId));

/** Ids of the scoped keys limited to the bound zone: the two hosts' keys. */
const hostKeys = Effect.gen(function* () {
  const { zoneId } = yield* stack;
  const ids = yield* core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
    Stream.filter(
      (key) => key.Resources?.dnszone?.some((entry) => entry.Id === String(zoneId)) === true,
    ),
    Stream.map((key) => key.Id),
    Stream.runCollect,
  );
  return [...ids].sort();
});

// `test.provider` supplies the bunny.net credentials the out-of-band reads
// use; the stack it hands over is not used.
describe(
  "bunny.net DNS zone bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:dns", "provider:cloudflare", "live"] },
  () => {
    describe("ReadZone", () => {
      test.provider(
        "reads the zone's settings, records, export and statistics",
        (_stack) =>
          Effect.gen(function* () {
            const { zoneId, domain } = yield* stack;
            const created = yield* core.addDnsRecord({
              zoneId,
              Type: 3,
              Name: "read-probe",
              Value: "out-of-band",
              Ttl: 120,
            });

            const zone = yield* call("reader", "/zone");
            expectOk(zone);
            expect(zone.result.zoneId).toBe(zoneId);
            expect(zone.result.domain).toBe(domain);
            expect(zone.result.nameservers).toEqual(["kiki.bunny.net", "coco.bunny.net"]);
            expect(zone.result.dnssec).toBe(false);

            const records = yield* call("reader", "/records", {
              type: "TXT",
              search: "read-probe",
            });
            expectOk(records);
            expect(records.result).toHaveLength(1);
            expect(records.result[0]).toMatchObject({
              recordId: created.Id,
              zoneId,
              type: "TXT",
              name: "read-probe",
              value: "out-of-band",
              ttl: 120,
              disabled: false,
              monitorType: "none",
              smartRoutingType: "none",
            });

            // The type filter leaves it out.
            const addresses = yield* call("reader", "/records", {
              type: "A",
              search: "read-probe",
            });
            expectOk(addresses);
            expect(addresses.result).toEqual([]);

            const exported = yield* call("reader", "/export");
            expectOk(exported);
            expect(exported.result).toContain(`read-probe.${domain}.`);
            expect(exported.result).toContain('"out-of-band"');

            const statistics = yield* call("reader", "/statistics");
            expectOk(statistics);
            expect(statistics.result).toEqual({
              totalQueriesServed: 0,
              queriesServedChart: {},
              normalQueriesServedChart: {},
              smartQueriesServedChart: {},
              queriesByTypeChart: {},
            });

            yield* core.deleteDnsRecord({ zoneId, id: created.Id ?? 0 });
          }),
        { timeout: 120_000 },
      );

      test.provider(
        "the host's key is refused on a write and on another zone",
        (_stack) =>
          Effect.gen(function* () {
            const { otherZoneId } = yield* stack;
            const write = yield* call("reader", "/add-with-bound-key");
            expect({ ok: write.ok, tag: write.tag }).toEqual({ ok: false, tag: "Forbidden" });
            const records = yield* liveRecords;
            expect(records.filter((record) => record.Name === "forbidden")).toEqual([]);

            const other = yield* call("reader", "/other-zone", { id: otherZoneId });
            expect({ ok: other.ok, tag: other.tag }).toEqual({ ok: false, tag: "Forbidden" });
          }),
        { timeout: 120_000 },
      );
    });

    describe("WriteZone", () => {
      test.provider(
        "adds, updates and deletes a record",
        (_stack) =>
          Effect.gen(function* () {
            const added = yield* call("writer", "/write/add", {
              type: "A",
              name: "write-probe",
              value: "192.0.2.10",
              ttl: 60,
            });
            expectOk(added);
            expect(added.result).toMatchObject({
              type: "A",
              name: "write-probe",
              value: "192.0.2.10",
              ttl: 60,
            });
            const recordId: number = added.result.recordId;
            expect(yield* liveRecord(recordId)).toMatchObject({
              Type: 0,
              Name: "write-probe",
              Value: "192.0.2.10",
              Ttl: 60,
            });

            const updated = yield* call("writer", "/write/update", {
              id: recordId,
              type: "A",
              value: "192.0.2.20",
              ttl: 120,
              comment: "changed by the worker",
            });
            expectOk(updated);
            expect(yield* liveRecord(recordId)).toMatchObject({
              Name: "write-probe",
              Value: "192.0.2.20",
              Ttl: 120,
              Comment: "changed by the worker",
            });

            const deleted = yield* call("writer", "/write/delete", { id: recordId });
            expectOk(deleted);
            expect(yield* liveRecord(recordId)).toBeUndefined();
          }),
        { timeout: 120_000 },
      );

      test(
        "a missing record fails with DnsRecordNotFound",
        Effect.gen(function* () {
          const updated = yield* call("writer", "/write/update", { id: 1, value: "192.0.2.1" });
          expect({ ok: updated.ok, tag: updated.tag }).toEqual({
            ok: false,
            tag: "DnsRecordNotFound",
          });
          const deleted = yield* call("writer", "/write/delete", { id: 1 });
          expect({ ok: deleted.ok, tag: deleted.tag }).toEqual({
            ok: false,
            tag: "DnsRecordNotFound",
          });
        }),
        { timeout: 120_000 },
      );

      test.provider(
        "imports a BIND zone file",
        (_stack) =>
          Effect.gen(function* () {
            const { zoneId } = yield* stack;
            const imported = yield* call("writer", "/write/import", {
              file: 'import-a 300 IN A 192.0.2.30\nimport-txt 300 IN TXT "imported text"\n',
            });
            expectOk(imported);
            expect(imported.result).toEqual({ successful: 2, failed: 0, skipped: 0 });

            const records = (yield* liveRecords).filter((record) =>
              record.Name?.startsWith("import-"),
            );
            expect(
              records.map((record) => [record.Name, record.Type, record.Value, record.Ttl]).sort(),
            ).toEqual([
              ["import-a", 0, "192.0.2.30", 300],
              ["import-txt", 3, "imported text", 300],
            ]);
            yield* Effect.forEach(records, (record) =>
              core.deleteDnsRecord({ zoneId, id: record.Id ?? 0 }),
            );
          }),
        { timeout: 120_000 },
      );

      test.provider(
        "the host's key is refused on another zone",
        (_stack) =>
          Effect.gen(function* () {
            const { otherZoneId } = yield* stack;
            const body = yield* call("writer", "/other-zone/add", { id: otherZoneId });
            expect({ ok: body.ok, tag: body.tag }).toEqual({ ok: false, tag: "Forbidden" });
            const other = yield* core.getDnsZone({ id: otherZoneId });
            expect(other.Records ?? []).toEqual([]);
          }),
        { timeout: 120_000 },
      );
    });

    describe("ReadWriteZone", () => {
      test.provider(
        "adds, lists, updates, deletes and reads the zone",
        (_stack) =>
          Effect.gen(function* () {
            const { zoneId, domain } = yield* stack;
            const body = yield* call("writer", "/readwrite/roundtrip", { name: "roundtrip" });
            expectOk(body);
            const { added, listed, updated, after, zoneFile, statistics, settings } = body.result;
            expect(listed).toEqual([added]);
            expect(added).toMatchObject({
              type: "TXT",
              name: "roundtrip",
              value: "first",
              ttl: 60,
            });
            expect(updated).toEqual([{ ...added, value: "second", ttl: 120 }]);
            expect(after).toEqual([]);
            expect(zoneFile).not.toContain("roundtrip");
            expect(statistics.totalQueriesServed).toBe(0);
            expect(settings).toMatchObject({ zoneId, domain });
            expect(yield* liveRecord(added.recordId)).toBeUndefined();
          }),
        { timeout: 120_000 },
      );
    });

    describe("BunnyBindings", { sequential: true }, () => {
      test.provider(
        "each host's grant survives a redeploy",
        (_stack) =>
          Effect.gen(function* () {
            const before = yield* hostKeys;
            expect(before).toHaveLength(2);

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and both keys still work.
            expect(yield* hostKeys).toEqual(before);
            expectOk(yield* call("reader", "/zone"));
            const added = yield* call("writer", "/write/add", {
              type: "A",
              name: "after-redeploy",
              value: "192.0.2.40",
            });
            expectOk(added);
            expect(yield* liveRecord(added.result.recordId)).toMatchObject({
              Name: "after-redeploy",
              Value: "192.0.2.40",
            });
            expectOk(yield* call("writer", "/write/delete", { id: added.result.recordId }));
          }),
        { timeout: 300_000 },
      );
    });
  },
);

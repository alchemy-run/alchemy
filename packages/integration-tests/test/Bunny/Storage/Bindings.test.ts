import { createHash } from "node:crypto";
import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import StorageBindingsScript, { Zone } from "./fixtures/script.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyStorageBindingsStack",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const script = yield* StorageBindingsScript;
    const zone = yield* Zone;
    return {
      url: script.url.as<string>(),
      releaseId: script.releaseId,
      zoneName: zone.name,
      storageZoneId: zone.storageZoneId,
      region: zone.region,
      password: zone.password,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A new `*.bunny.run` hostname and a new release take a few seconds to
// serve: retry until the route answers JSON. A typed refusal (`ok: false`)
// is an answer too.
const call = (route: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

// Out-of-band: the storage API with the zone's own password, from the test.
const outOfBand = <A, E>(
  use: (zone: { storageZoneName: string }) => Effect.Effect<A, E, storage.BunnyStorageOpContext>,
) =>
  Effect.gen(function* () {
    const { zoneName, region, password } = yield* stack;
    return yield* use({ storageZoneName: zoneName }).pipe(
      Effect.provide(
        Bunny.storageCredentials({ password: password as Redacted.Redacted<string>, region }),
      ),
    );
  });

const download = (path: string) =>
  outOfBand((zone) =>
    storage
      .downloadFile({ ...zone, path })
      .pipe(Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body)))),
  );

const exists = (path: string) =>
  download(path).pipe(
    Effect.as(true),
    Effect.catchTag("ObjectNotFound", () => Effect.succeed(false)),
  );

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex").toUpperCase();

// A UTC day, `back` days before today, as the statistics APIs write one.
const day = (back: number) =>
  Effect.sync(() => new Date(Date.now() - back * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));

describe(
  "Edge Storage bindings on a bunny.net Edge Script",
  {
    tags: ["provider:bunny", "provider:bunny:storage", "provider:bunny:scripting", "live"],
    sequential: true,
  },
  () => {
    describe("ReadZone", () => {
      test(
        "lists and downloads a file uploaded out-of-band",
        Effect.gen(function* () {
          yield* outOfBand((zone) =>
            storage.uploadFile({ ...zone, path: "read/hello.txt", body: "hello from the test" }),
          );

          const listed = yield* call("/read/list", { path: "read/" });
          expectOk(listed);
          expect(listed.result).toEqual(["hello.txt"]);

          const downloaded = yield* call("/read/download", { path: "read/hello.txt" });
          expectOk(downloaded);
          expect(downloaded.result).toBe("hello from the test");
        }),
        { timeout: 120_000 },
      );

      test(
        "a missing file fails with ObjectNotFound",
        Effect.gen(function* () {
          const body = yield* call("/read/download", { path: "read/missing.txt" });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("ObjectNotFound");
        }),
        { timeout: 120_000 },
      );

      test(
        "the bound read-only password cannot write",
        Effect.gen(function* () {
          const body = yield* call("/read/upload-with-bound-password", {
            path: "read/forbidden.txt",
          });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("Unauthorized");
          expect(yield* exists("read/forbidden.txt")).toBe(false);
        }),
        { timeout: 120_000 },
      );
    });

    describe("WriteZone", () => {
      test(
        "uploads a checksummed file and deletes it",
        Effect.gen(function* () {
          const uploaded = yield* call("/write/upload", {
            path: "write/note.txt",
            text: "written by the script",
            checksum: sha256("written by the script"),
          });
          expectOk(uploaded);
          expect(yield* download("write/note.txt")).toBe("written by the script");

          const deleted = yield* call("/write/delete", { path: "write/note.txt" });
          expectOk(deleted);
          expect(yield* exists("write/note.txt")).toBe(false);
        }),
        { timeout: 120_000 },
      );

      test(
        "a wrong checksum fails with ChecksumMismatch and stores nothing",
        Effect.gen(function* () {
          const body = yield* call("/write/upload", {
            path: "write/corrupt.txt",
            text: "what was sent",
            checksum: sha256("something else"),
          });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("ChecksumMismatch");
          expect(yield* exists("write/corrupt.txt")).toBe(false);
        }),
        { timeout: 120_000 },
      );

      test(
        "deleting a missing file fails with ObjectNotFound",
        Effect.gen(function* () {
          const body = yield* call("/write/delete", { path: "write/missing.txt" });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("ObjectNotFound");
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadWriteZone", () => {
      test(
        "uploads, lists, downloads and deletes a file",
        Effect.gen(function* () {
          const path = "readwrite/roundtrip.txt";
          expectOk(yield* call("/readwrite/upload", { path, text: "there and back" }));
          expect(yield* download(path)).toBe("there and back");

          const listed = yield* call("/readwrite/list", { path: "readwrite/" });
          expectOk(listed);
          expect(listed.result).toEqual(["roundtrip.txt"]);

          const downloaded = yield* call("/readwrite/download", { path });
          expectOk(downloaded);
          expect(downloaded.result).toBe("there and back");

          expectOk(yield* call("/readwrite/delete", { path }));
          expect(yield* exists(path)).toBe(false);
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadStatistics", () => {
      test(
        "reads the bound zone's storage and egress statistics",
        Effect.gen(function* () {
          const stats = yield* call("/statistics");
          expectOk(stats);
          // One point per day, the last 30 days by default.
          const stored = Object.keys(stats.result.StorageUsedChart);
          expect(stored.length).toBeGreaterThanOrEqual(28);
          expect(Object.keys(stats.result.FileCountChart)).toEqual(stored);

          const egress = yield* call("/statistics/egress");
          expectOk(egress);
          expect(Object.keys(egress.result.HttpEgressChart).length).toBeGreaterThanOrEqual(28);
          // The total is the sum of the total chart.
          expect(egress.result.TotalEgress).toEqual(
            Object.values<number>(egress.result.TotalEgressChart).reduce((a, b) => a + b, 0),
          );

          const from = yield* day(1);
          const to = yield* day(0);
          const hourly = yield* call("/statistics/egress", { from, to, hourly: "true" });
          expectOk(hourly);
          // Two days, hour by hour.
          expect(Object.keys(hourly.result.HttpEgressChart)).toHaveLength(48);
        }),
        { timeout: 120_000 },
      );

      test(
        "another storage zone fails with Forbidden",
        Effect.gen(function* () {
          const refused = yield* call("/other/statistics");
          expect({ ok: refused.ok, tag: refused.tag }).toEqual({ ok: false, tag: "Forbidden" });
        }),
        { timeout: 120_000 },
      );

      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the host's key holds one permission on one storage zone",
        (_stack) =>
          Effect.gen(function* () {
            const { storageZoneId } = yield* stack;
            // The keys limited to this stack's zone: the host's one.
            const hostKeys = yield* core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Resources?.storagezone?.some(
                    (entry) => entry.Id === String(storageZoneId),
                  ) === true,
              ),
              Stream.runCollect,
              Effect.map((keys) => [...keys]),
            );
            expect(hostKeys).toHaveLength(1);
            expect(hostKeys[0]?.Permissions).toEqual(["storagezone.statistics"]);
            expect(hostKeys[0]?.Resources?.storagezone?.map((entry) => entry.Id)).toEqual([
              String(storageZoneId),
            ]);
            // The permission reads neither the zone's settings nor its passwords.
            const refused = yield* call("/zone/read");
            expect({ ok: refused.ok, tag: refused.tag }).toEqual({ ok: false, tag: "Forbidden" });
          }),
        { timeout: 120_000 },
      );
    });

    describe("redeploy", () => {
      test(
        "the bound credentials survive an unchanged redeploy",
        Effect.gen(function* () {
          const { releaseId } = yield* stack;
          const again = yield* deploy(Stack);
          // Nothing changed, so no secret was rewritten and nothing released.
          expect(again.releaseId).toBe(releaseId);

          expectOk(yield* call("/read/list", { path: "read/" }));
          const uploaded = yield* call("/write/upload", {
            path: "redeploy/note.txt",
            text: "after redeploy",
          });
          expectOk(uploaded);
          expect(yield* download("redeploy/note.txt")).toBe("after redeploy");
          const read = yield* call("/readwrite/download", { path: "redeploy/note.txt" });
          expectOk(read);
          expect(read.result).toBe("after redeploy");
          // The scoped key's grant too.
          expectOk(yield* call("/statistics"));
        }),
        { timeout: 300_000 },
      );
    });
  },
);

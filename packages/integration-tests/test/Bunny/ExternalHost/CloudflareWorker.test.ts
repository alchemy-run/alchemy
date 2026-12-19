import { createHash } from "node:crypto";
import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ExternalHostWorker, { Zone } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyExternalHostStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* ExternalHostWorker;
    const zone = yield* Zone;
    return {
      url: worker.url.as<string>(),
      zoneId: zone.storageZoneId,
      zoneName: zone.name,
      region: zone.region,
      password: zone.password,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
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

describe(
  "bunny.net bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:storage", "provider:cloudflare", "live"] },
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
          expect(listed.result).toContain("hello.txt");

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
            text: "written by the worker",
            checksum: sha256("written by the worker"),
          });
          expectOk(uploaded);
          expect(yield* download("write/note.txt")).toBe("written by the worker");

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
        "uploads, downloads, lists and deletes a file",
        Effect.gen(function* () {
          const body = yield* call("/readwrite/roundtrip", {
            path: "readwrite/roundtrip.txt",
            text: "there and back",
          });
          expectOk(body);
          expect(body.result.downloaded).toBe("there and back");
          expect(body.result.listed).toContain("roundtrip.txt");
          expect(body.result.after).not.toContain("roundtrip.txt");
          expect(yield* exists("readwrite/roundtrip.txt")).toBe(false);
        }),
        { timeout: 120_000 },
      );
    });

    describe("BunnyBindings", { sequential: true }, () => {
      test(
        "the host's scoped key reads the bound zone and nothing else",
        Effect.gen(function* () {
          const { zoneName } = yield* stack;
          const zone = yield* call("/account/zone");
          expectOk(zone);
          expect(zone.result.name).toBe(zoneName);

          const pullZones = yield* call("/account/pull-zones");
          expect(pullZones.ok).toBe(false);
          expect(pullZones.tag).toBe("Forbidden");
        }),
        { timeout: 120_000 },
      );

      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the bound credentials survive a redeploy",
        (_stack) =>
          Effect.gen(function* () {
            // The keys limited to this stack's zone: the host's one.
            const { zoneId } = yield* stack;
            const hostKeys = core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Resources?.storagezone?.some((entry) => entry.Id === String(zoneId)) === true,
              ),
              Stream.map((key) => key.Id),
              Stream.runCollect,
              Effect.map((ids) => [...ids]),
            );
            const before = yield* hostKeys;
            expect(before).toHaveLength(1);

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and both credentials still work.
            expect(yield* hostKeys).toEqual(before);
            expectOk(yield* call("/account/zone"));
            expectOk(yield* call("/read/list", { path: "/" }));
            const uploaded = yield* call("/write/upload", {
              path: "redeploy/note.txt",
              text: "after redeploy",
            });
            expectOk(uploaded);
            expect(yield* download("redeploy/note.txt")).toBe("after redeploy");
          }),
        { timeout: 300_000 },
      );
    });
  },
);

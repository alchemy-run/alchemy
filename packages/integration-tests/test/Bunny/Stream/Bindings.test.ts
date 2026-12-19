import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as stream from "@distilled.cloud/bunny/stream";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { TINY_MP4_SHA256, tinyMp4 } from "./fixtures/video.ts";
import StreamBindingsWorker, { Library } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyStreamBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* StreamBindingsWorker;
    const library = yield* Library;
    return {
      url: worker.url.as<string>(),
      libraryId: library.libraryId,
      apiKey: library.apiKey,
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

// Out-of-band: the stream API with the library's own key, from the test. The
// stream API sees a new library a second or two after the core API made it.
const outOfBand = <A, E extends { readonly _tag: string }>(
  use: (libraryId: number) => Effect.Effect<A, E, stream.BunnyOpContext>,
) =>
  Effect.gen(function* () {
    const { libraryId, apiKey } = yield* stack;
    return yield* use(libraryId).pipe(
      Effect.retry({
        while: (error) => error._tag === "VideoLibraryNotFound",
        schedule: Schedule.spaced("1 second"),
        times: 10,
      }),
      Effect.provide(Bunny.credentials({ apiKey: apiKey as Redacted.Redacted<string> })),
    );
  });

const observed = (videoId: string) =>
  outOfBand((libraryId) => stream.getVideo({ libraryId, videoId }));

const exists = (videoId: string) =>
  observed(videoId).pipe(
    Effect.as(true),
    Effect.catchTag("VideoNotFound", () => Effect.succeed(false)),
  );

const titled = (search: string) =>
  outOfBand((libraryId) =>
    stream.listVideos.items({ libraryId, search }).pipe(
      Stream.map((video) => video.title),
      Stream.runCollect,
      Effect.map((titles) => [...titles]),
    ),
  );

// The list lags a write by a second or two: ask until it shows `expected`.
const listed = (route: string, search: string, expected: string[]) =>
  call(route, { search }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (body) => JSON.stringify(body.result) === JSON.stringify(expected),
      times: 10,
    }),
  );

// bunny.net hashes the file it received a moment after the upload, before it
// encodes anything: the hash proves the bytes arrived as they were sent.
const uploadedHash = (videoId: string) =>
  observed(videoId).pipe(
    Effect.map((video) => video.originalHash),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (hash) => hash != null,
      times: 15,
    }),
  );

const MISSING = "00000000-0000-0000-0000-000000000000";

// A UTC day, `back` days before today, as the statistics APIs write one.
const day = (back: number) =>
  Effect.sync(() => new Date(Date.now() - back * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));

describe(
  "bunny.net Stream bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:stream", "provider:cloudflare", "live"] },
  () => {
    describe("ReadLibrary", () => {
      test(
        "reads and lists a video created out-of-band, with its playback data",
        Effect.gen(function* () {
          const video = yield* outOfBand((libraryId) =>
            stream.createVideo({ libraryId, title: "read-library-probe" }),
          );

          const got = yield* call("/read/get", { id: video.guid });
          expectOk(got);
          expect(got.result).toMatchObject({
            guid: video.guid,
            title: "read-library-probe",
            status: 0,
          });

          const list = yield* listed("/read/list", "read-library-probe", ["read-library-probe"]);
          expectOk(list);
          expect(list.result).toEqual(["read-library-probe"]);

          const { libraryId } = yield* stack;
          const playback = yield* call("/read/playback", { id: video.guid });
          expectOk(playback);
          expect(playback.result.playTitle).toBe("read-library-probe");
          expect(playback.result.heatmap).toEqual({});
          expect(playback.result.days).toBeGreaterThan(0);
          expect(playback.result.embedHtml).toContain(`/embed/${libraryId}/${video.guid}`);
          expect(playback.result.embedWidth).toBeLessThanOrEqual(320);
        }),
        { timeout: 120_000 },
      );

      test(
        "lists and reads a collection created out-of-band",
        Effect.gen(function* () {
          const collection = yield* outOfBand((libraryId) =>
            stream.createCollection({ libraryId, name: "read-library-collection" }),
          );
          const body = yield* call("/read/collections", { search: "read-library-collection" });
          expectOk(body);
          expect(body.result).toEqual({
            names: ["read-library-collection"],
            one: "read-library-collection",
          });
          const one = yield* call("/read/collection", { id: collection.guid ?? MISSING });
          expectOk(one);
          expect(one.result).toBe("read-library-collection");
        }),
        { timeout: 120_000 },
      );

      test(
        "a missing video fails with VideoNotFound, a missing collection with CollectionNotFound",
        Effect.gen(function* () {
          const video = yield* call("/read/get", { id: MISSING });
          expect(video.ok).toBe(false);
          expect(video.tag).toBe("VideoNotFound");
          const collection = yield* call("/read/collection", { id: MISSING });
          expect(collection.ok).toBe(false);
          expect(collection.tag).toBe("CollectionNotFound");
        }),
        { timeout: 120_000 },
      );

      test(
        "the bound read-only key cannot write",
        Effect.gen(function* () {
          const body = yield* call("/read/create-with-bound-key", { title: "read-only-refused" });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("Forbidden");
          expect(yield* titled("read-only-refused")).toEqual([]);
        }),
        { timeout: 120_000 },
      );
    });

    describe("WriteLibrary", () => {
      test(
        "creates, renames, captions, uploads and deletes a video",
        Effect.gen(function* () {
          const created = yield* call("/write/create", { title: "write-library-video" });
          expectOk(created);
          const id: string = created.result.guid;
          expect(created.result.status).toBe(0);
          expect((yield* observed(id)).title).toBe("write-library-video");

          // Renamed before the upload: an update made as an encode finishes is
          // overwritten by the encoder's last write.
          const renamed = yield* call("/write/update", { id, title: "write-library-renamed" });
          expectOk(renamed);
          expect(renamed.result).toBe("write-library-renamed");
          expect((yield* observed(id)).title).toBe("write-library-renamed");

          const captioned = yield* call("/write/caption", { id });
          expectOk(captioned);
          expect(captioned.result.valid).toBe(true);
          expect((yield* observed(id)).captions?.map((caption) => caption.srclang)).toEqual(["en"]);
          expectOk(yield* call("/write/delete-caption", { id }));
          expect((yield* observed(id)).captions).toEqual([]);

          const thumbnail = yield* call("/write/thumbnail", { id });
          expect(thumbnail.ok).toBe(false);
          expect(thumbnail.tag).toBe("InvalidThumbnailFile");

          expectOk(yield* call("/write/upload", { id }));
          expect(yield* uploadedHash(id)).toBe(TINY_MP4_SHA256);

          const again = yield* call("/write/upload", { id });
          expect(again.ok).toBe(false);
          expect(again.tag).toBe("VideoAlreadyUploaded");

          const storage = yield* call("/write/storage", { id });
          expectOk(storage);
          expect(storage.result).toBe(true);

          expectOk(yield* call("/write/delete", { id }));
          expect(yield* exists(id)).toBe(false);
        }),
        { timeout: 120_000 },
      );

      test(
        "creates and renames a collection, puts a video in it, and deletes it",
        Effect.gen(function* () {
          const created = yield* call("/write/collection", { title: "write-library-collection" });
          expectOk(created);
          const collectionId: string = created.result.guid;
          const collection = yield* outOfBand((libraryId) =>
            stream.getCollection({ libraryId, collectionId }),
          );
          expect(collection.name).toBe("write-library-collection renamed");

          const video = yield* call("/write/create", {
            title: "write-library-collected",
            collection: collectionId,
          });
          expectOk(video);
          expect((yield* observed(video.result.guid)).collectionId).toBe(collectionId);

          const missing = yield* call("/write/create", {
            title: "write-library-uncollected",
            collection: MISSING,
          });
          expect(missing.ok).toBe(false);
          expect(missing.tag).toBe("CollectionNotFound");

          // Deleting the collection deletes the video in it.
          expectOk(yield* call("/write/delete-collection", { id: collectionId }));
          const gone = yield* outOfBand((libraryId) =>
            stream.getCollection({ libraryId, collectionId }).pipe(
              Effect.as(false),
              Effect.catchTag("CollectionNotFound", () => Effect.succeed(true)),
            ),
          );
          expect(gone).toBe(true);
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadWriteLibrary", () => {
      test(
        "creates, uploads, reads, renames, lists and deletes a video",
        Effect.gen(function* () {
          const body = yield* call("/readwrite/roundtrip", { title: "read-write-roundtrip" });
          expectOk(body);
          expect(body.result.createdStatus).toBe(0);
          // Uploaded: the video left `created` (0) and has not failed (5, 6).
          expect([1, 2, 3, 4]).toContain(body.result.uploadedStatus);
          expect(body.result.updated).toBe(true);
          expect(body.result.renamed).toBe("read-write-roundtrip renamed");
          expect(body.result.after).toBe("gone");
          expect(yield* exists(body.result.guid)).toBe(false);

          yield* outOfBand((libraryId) =>
            stream.createVideo({ libraryId, title: "read-write-listed" }),
          );
          const list = yield* listed("/readwrite/list", "read-write-listed", ["read-write-listed"]);
          expectOk(list);
          expect(list.result).toEqual(["read-write-listed"]);
        }),
        { timeout: 120_000 },
      );
    });

    // One service per operation: one video goes through all five.
    describe("ReadStatistics", () => {
      test(
        "reads the bound library's DRM and transcription usage",
        Effect.gen(function* () {
          const from = yield* day(7);
          const to = yield* day(0);
          const drm = yield* call("/statistics/drm", { from, to });
          expectOk(drm);
          // No license was issued; one point per day of the range asked for.
          expect(drm.result.TotalLicensesIssued).toBe(0);
          expect(Object.keys(drm.result.LicensesIssuedChart)).toHaveLength(8);

          const transcribed = yield* call("/statistics/transcribing");
          expectOk(transcribed);
          expect(transcribed.result.TotalTranscriptionSeconds).toBe(0);
          // The last two weeks by default.
          expect(
            Object.keys(transcribed.result.TranscriptionSecondsChart).length,
          ).toBeGreaterThanOrEqual(14);
        }),
        { timeout: 120_000 },
      );

      test(
        "another library fails with Forbidden",
        Effect.gen(function* () {
          const refused = yield* call("/other/statistics/drm");
          expect({ ok: refused.ok, tag: refused.tag }).toEqual({ ok: false, tag: "Forbidden" });
        }),
        { timeout: 120_000 },
      );

      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the host's key holds one permission on one library",
        (_stack) =>
          Effect.gen(function* () {
            const { libraryId } = yield* stack;
            // The keys limited to this stack's library: the host's one.
            const hostKeys = yield* core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Resources?.videolibrary?.some((entry) => entry.Id === String(libraryId)) ===
                  true,
              ),
              Stream.runCollect,
              Effect.map((keys) => [...keys]),
            );
            expect(hostKeys).toHaveLength(1);
            expect(hostKeys[0]?.Permissions).toEqual(["videolibrary.statistics"]);
            expect(hostKeys[0]?.Resources?.videolibrary?.map((entry) => entry.Id)).toEqual([
              String(libraryId),
            ]);
            // The permission reads neither the library's settings nor its API keys.
            const refused = yield* call("/library/read");
            expect({ ok: refused.ok, tag: refused.tag }).toEqual({ ok: false, tag: "Forbidden" });
          }),
        { timeout: 120_000 },
      );
    });

    describe("per-operation services", { sequential: true }, () => {
      let videoId = MISSING;

      describe("CreateVideo", () => {
        test(
          "creates a video record",
          Effect.gen(function* () {
            const body = yield* call("/op/create", { title: "per-operation-video" });
            expectOk(body);
            videoId = body.result.guid;
            const video = yield* observed(videoId);
            expect(video.title).toBe("per-operation-video");
            expect(video.status).toBe(0);
          }),
          { timeout: 120_000 },
        );
      });

      describe("UploadVideo", () => {
        test(
          "streams the request body to the video with its length",
          Effect.gen(function* () {
            const { url } = yield* stack;
            const body = yield* HttpClient.execute(
              HttpClientRequest.post(`${url}/op/upload?id=${videoId}`).pipe(
                HttpClientRequest.bodyUint8Array(tinyMp4(), "video/mp4"),
              ),
            ).pipe(
              Effect.timeout("60 seconds"),
              Effect.flatMap((response) => response.json),
              Effect.map((json) => json as Body),
            );
            expectOk(body);
            expect(yield* uploadedHash(videoId)).toBe(TINY_MP4_SHA256);
          }),
          { timeout: 120_000 },
        );
      });

      describe("GetVideo", () => {
        test(
          "reads the video, and fails with VideoNotFound for a missing one",
          Effect.gen(function* () {
            const body = yield* call("/op/get", { id: videoId });
            expectOk(body);
            expect(body.result).toMatchObject({ guid: videoId, title: "per-operation-video" });
            const missing = yield* call("/op/get", { id: MISSING });
            expect(missing.ok).toBe(false);
            expect(missing.tag).toBe("VideoNotFound");
          }),
          { timeout: 120_000 },
        );
      });

      describe("ListVideos", () => {
        test(
          "lists the videos matching a search",
          Effect.gen(function* () {
            const body = yield* listed("/op/list", "per-operation-video", ["per-operation-video"]);
            expectOk(body);
            expect(body.result).toEqual(["per-operation-video"]);
            const none = yield* call("/op/list", { search: "no-such-video-title" });
            expectOk(none);
            expect(none.result).toEqual([]);
          }),
          { timeout: 120_000 },
        );
      });

      describe("DeleteVideo", () => {
        test(
          "deletes the video",
          Effect.gen(function* () {
            expectOk(yield* call("/op/delete", { id: videoId }));
            expect(yield* exists(videoId)).toBe(false);
          }),
          { timeout: 120_000 },
        );
      });

      test(
        "the bound keys survive a redeploy",
        Effect.gen(function* () {
          yield* deploy(Stack);
          const created = yield* call("/write/create", { title: "after-redeploy" });
          expectOk(created);
          const got = yield* call("/read/get", { id: created.result.guid });
          expectOk(got);
          expect(got.result.title).toBe("after-redeploy");
          const refused = yield* call("/read/create-with-bound-key", { title: "still-refused" });
          expect(refused.tag).toBe("Forbidden");
          // The scoped key's grant too.
          expectOk(yield* call("/statistics/transcribing"));
          expectOk(yield* call("/op/delete", { id: created.result.guid }));
          expect(yield* exists(created.result.guid)).toBe(false);
        }),
        { timeout: 300_000 },
      );
    });
  },
);

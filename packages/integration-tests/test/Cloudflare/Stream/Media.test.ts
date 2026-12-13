import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { videoDimensions } from "./fixtures/media/mp4.ts";
import Stack from "./fixtures/media/stack.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
});

class WorkerNotReady extends Data.TaggedError("WorkerNotReady")<{
  status: number;
  body: string;
}> {}

const tags = [
  "provider:cloudflare",
  "provider:cloudflare:stream",
  "provider:cloudflare:worker",
  "live",
];

/** The checked-in input: a 1 second, 640x360 H.264 MP4 with no audio. */
const readTinyVideo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFile(path.join(import.meta.dirname, "fixtures", "media", "tiny.mp4"));
});

// A fresh workers.dev URL serves Cloudflare's placeholder pages ("There is
// nothing here yet", "Error 1104 / Script not found") while the version
// propagates. Retry through those, and surface anything else.
const looksLikeCloudflarePlaceholder = (body: string) =>
  body.includes("There is nothing here yet") ||
  body.includes("Script not found") ||
  body.includes("cf-error-code");

const postVideo = (url: string, body: Uint8Array) =>
  HttpClient.execute(HttpClientRequest.post(url).pipe(HttpClientRequest.bodyUint8Array(body))).pipe(
    Effect.flatMap((res) =>
      res.status === 404 || res.status >= 500
        ? res.text.pipe(
            Effect.flatMap((text) =>
              looksLikeCloudflarePlaceholder(text) || res.status === 404
                ? Effect.fail(new WorkerNotReady({ status: res.status, body: text }))
                : Effect.succeed(res),
            ),
          )
        : Effect.succeed(res),
    ),
    Effect.retry({
      while: (e) => e._tag === "WorkerNotReady",
      schedule: Schedule.max([
        Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("5 seconds")]),
        Schedule.recurs(20),
      ]),
    }),
  );

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

test(
  "effect worker resizes a video via yield* Stream.Media",
  Effect.gen(function* () {
    const { effectWorkerUrl } = yield* stack;
    const input = yield* readTinyVideo;
    expect(videoDimensions(input)).toEqual({ width: 640, height: 360 });

    const res = yield* postVideo(effectWorkerUrl, input);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("video/mp4");
    const output = new Uint8Array(yield* res.arrayBuffer);
    expect(videoDimensions(output)).toEqual({ width: 320, height: 180 });
  }),
  { tags, timeout: 240_000 },
);

test(
  "async worker resizes a video via env.MEDIA",
  Effect.gen(function* () {
    const { asyncWorkerUrl } = yield* stack;
    const res = yield* postVideo(asyncWorkerUrl, yield* readTinyVideo);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("video/mp4");
    const output = new Uint8Array(yield* res.arrayBuffer);
    expect(videoDimensions(output)).toEqual({ width: 320, height: 180 });
  }),
  { tags, timeout: 240_000 },
);

test(
  "effect worker fails with a tagged MediaError on input that isn't a video",
  Effect.gen(function* () {
    const { effectWorkerUrl } = yield* stack;
    const res = yield* postVideo(effectWorkerUrl, new TextEncoder().encode("not a video"));
    expect(res.status).toBe(422);
    const body = (yield* res.json) as { error: string; code?: number };
    expect(body.error).toBe("MediaError");
    // 9412: "Could not transform media: Unable to validate video file".
    expect(body.code).toBe(9412);
  }),
  { tags, timeout: 240_000 },
);

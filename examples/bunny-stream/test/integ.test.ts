import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as core from "@distilled.cloud/bunny/core";
import * as stream from "@distilled.cloud/bunny/stream";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// Out-of-band calls to the bunny.net API use the credentials the deploy uses.
const BunnyApi = Layer.mergeAll(Bunny.BunnyAuth, Bunny.fromAuthProvider(), FetchHttpClient.layer);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs === undefined) return;
    const status = yield* core.getVideoLibrary({ id: outputs.libraryId }).pipe(
      Effect.as("found"),
      Effect.catchTag("VideoLibraryNotFound", () => Effect.succeed("gone")),
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (status) => status === "gone",
        times: 10,
      }),
      Effect.provide(BunnyApi),
    );
    expect(status).toBe("gone");
  }),
  { timeout: 300_000 },
);

/** GET a route of the script as JSON until `accept` holds. */
const getUntil = <A>(route: string, accept: (body: A) => boolean) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const response = yield* HttpClient.get(`${url}${route}`);
    return (yield* response.json) as A;
  }).pipe(
    Effect.filterOrFail(accept),
    // A new `*.bunny.run` hostname takes a few seconds to serve, and the
    // list shows a new video a second or two after it was created.
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
  );

test(
  "the script lists the library's collection",
  Effect.gen(function* () {
    const { collectionId, collectionName } = yield* stack;
    const collections = yield* getUntil<Array<{ guid: string; name: string }>>(
      "/collections",
      (body) => Array.isArray(body) && body.length === 1,
    );
    expect(collections).toEqual([{ guid: collectionId, name: collectionName }]);
  }),
  { timeout: 120_000 },
);

test(
  "the script lists a video created with the library's key",
  Effect.gen(function* () {
    const { libraryId, apiKey, collectionId } = yield* stack;

    // Out-of-band: the Stream API with the library's own key. It sees a new
    // library a second or two after the account API made it.
    const video = yield* stream
      .createVideo({ libraryId, title: "Launch trailer", collectionId })
      .pipe(
        Effect.retry({
          while: (error) => error._tag === "VideoLibraryNotFound",
          schedule: Schedule.spaced("1 second"),
          times: 10,
        }),
        Effect.provide(Bunny.credentials({ apiKey: apiKey as Redacted.Redacted<string> })),
      );

    const listed = yield* getUntil<Array<{ guid: string; title: string }>>(
      `/videos?collection=${collectionId}`,
      (body) => Array.isArray(body) && body.length === 1,
    );
    expect(listed).toEqual([{ guid: video.guid, title: "Launch trailer" }]);
  }),
  { timeout: 120_000 },
);

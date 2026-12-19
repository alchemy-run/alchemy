import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Bunny.providers(), Cloudflare.providers()),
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
    const status = yield* core.getPullZone({ id: outputs.pullZoneId }).pipe(
      Effect.as("found"),
      Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone")),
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

/** PUT a file through the Worker; a fresh workers.dev URL takes a few seconds to serve. */
const publish = (path: string, text: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const response = yield* HttpClient.execute(
      HttpClientRequest.put(`${url}/files/${path}`).pipe(HttpClientRequest.bodyText(text)),
    ).pipe(
      Effect.filterOrFail((response) => response.status === 201),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    return (yield* response.json) as { url: string };
  });

/** GET a CDN URL until it serves `text`: a new hostname, or a purge, takes a few seconds. */
const served = (url: string, text: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) => response.text),
    Effect.filterOrFail((body) => body === text),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
  );

test(
  "the Worker publishes a file that bunny.net's CDN serves, and purges it on change",
  Effect.gen(function* () {
    const { cdnUrl, zoneName, region, password } = yield* stack;

    const first = yield* publish("notes/hello.txt", "first version");
    expect(first.url).toBe(`${cdnUrl}/notes/hello.txt`);
    expect(yield* served(first.url, "first version")).toBe("first version");

    // The CDN has the first version cached: the purge makes it fetch the second.
    yield* publish("notes/hello.txt", "second version");
    expect(yield* served(first.url, "second version")).toBe("second version");

    // The file is in the storage zone: read it with the zone's own password.
    const stored = yield* storage
      .downloadFile({ storageZoneName: zoneName, path: "notes/hello.txt" })
      .pipe(
        Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
        Effect.provide(
          Bunny.storageCredentials({ password: password as Redacted.Redacted<string>, region }),
        ),
      );
    expect(stored).toBe("second version");
  }),
  { timeout: 180_000 },
);

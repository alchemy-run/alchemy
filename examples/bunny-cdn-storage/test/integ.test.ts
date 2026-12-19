import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as core from "@distilled.cloud/bunny/core";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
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

// A new `*.b-cdn.net` hostname takes a few seconds to serve.
const served = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
  );

test(
  "serves the uploaded files through the CDN hostname",
  Effect.gen(function* () {
    const { url, fileCount } = yield* stack;
    expect(url).toMatch(/^https:\/\/[a-z0-9-]+\.b-cdn\.net$/);
    expect(fileCount).toBe(2);

    const text = yield* served(`${url}/hello.txt`);
    expect(yield* text.text).toBe("hello from the edge\n");
    // The edge rule set the header on the `.txt` file only.
    expect(text.headers["cache-control"]).toBe("public, max-age=3600");

    const json = yield* served(`${url}/data.json`);
    expect(yield* json.json).toEqual({ version: 1 });
    expect(json.headers["cache-control"]).not.toBe("public, max-age=3600");
  }),
  { timeout: 120_000 },
);

test(
  "the pull zone has the storage zone as its origin and carries the edge rule",
  Effect.gen(function* () {
    const { pullZoneId, storageZoneId, edgeRuleId } = yield* stack;
    const zone = yield* core.getPullZone({ id: pullZoneId }).pipe(Effect.provide(BunnyApi));
    expect(zone.StorageZoneId).toBe(storageZoneId);
    expect((zone.EdgeRules ?? []).map((rule) => rule.Guid)).toEqual([edgeRuleId]);
  }),
  { timeout: 60_000 },
);

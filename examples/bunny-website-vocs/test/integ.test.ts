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

// Destroy, then prove the pull zone is gone.
afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs?.pullZoneId === undefined) return;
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

const base = Effect.map(stack, ({ url }) => {
  if (!url) throw new Error("expected the site to expose a url");
  return String(url).replace(/\/+$/, "");
});

/** GET `url` until it answers `status` with `expected` in the body: a new `*.b-cdn.net` host takes a few seconds. */
const getWhen = (url: string, expected = "", status = 200) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((res) =>
      res.status === status
        ? Effect.map(res.text, (body) => ({ body, headers: res.headers }))
        : Effect.fail(new Error(`${url}: HTTP ${res.status}`)),
    ),
    Effect.filterOrFail(
      (page) => page.body.includes(expected),
      () => new Error(`${url} does not serve "${expected}" yet`),
    ),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }),
  );

test(
  "the pull zone serves the prerendered documentation pages",
  Effect.gen(function* () {
    const url = yield* base;
    const { pullZoneId, storageZoneId } = yield* stack;
    expect(new URL(url).hostname).toMatch(/\.b-cdn\.net$/);
    const home = yield* getWhen(`${url}/`, "Alchemy with Vocs");
    expect(home.headers["cdn-pullzone"]).toBe(String(pullZoneId));
    yield* getWhen(`${url}/guide`, "Deployment guide");
    yield* getWhen(`${url}/counter`, "Interactive component");

    // Assets-only: the pull zone's origin is the storage zone, with no script.
    const zone = yield* core.getPullZone({ id: pullZoneId! }).pipe(Effect.provide(BunnyApi));
    expect(zone.StorageZoneId).toBe(storageZoneId);
    expect(zone.MiddlewareScriptId ?? 0).toBe(0);
  }),
  { timeout: 120_000 },
);

test(
  "serves public and generated files, and a 404 page for unknown paths",
  Effect.gen(function* () {
    const url = yield* base;
    yield* getWhen(`${url}/hello.txt`, "Vocs public directory");
    yield* getWhen(`${url}/llms.txt`, "Alchemy with Vocs");
    const missing = yield* getWhen(`${url}/no-such-page`, "", 404);
    expect(missing.headers["content-type"]).toContain("text/html");
  }),
  { timeout: 120_000 },
);

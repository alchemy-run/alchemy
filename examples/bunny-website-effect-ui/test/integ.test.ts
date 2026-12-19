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
  "the storage zone serves the prerendered pages",
  Effect.gen(function* () {
    const url = yield* base;
    const { pullZoneId } = yield* stack;
    expect(new URL(url).hostname).toMatch(/\.b-cdn\.net$/);
    // Prerendered at build time: the page shows the count it was built
    // with, not the query's.
    const home = yield* getWhen(`${url}/?count=7`, 'id="page">Home<');
    expect(home.headers["cdn-pullzone"]).toBe(String(pullZoneId));
    expect(home.body).toContain('id="count">0<');
    // `about.html`, stored at `about/index.html` too so `/about` serves it.
    const about = yield* getWhen(`${url}/about?count=9`, 'id="page">About<');
    expect(about.body).toContain('id="count">0<');
    expect(about.headers["cache-control"]).toContain("s-maxage=31536000");
  }),
  { timeout: 120_000 },
);

test(
  "the Edge Script renders every other path",
  Effect.gen(function* () {
    const url = yield* base;
    const { pullZoneId, scriptId } = yield* stack;
    const counter = yield* getWhen(`${url}/counter/42?count=3`, 'id="page">Counter<');
    expect(counter.body).toContain('id="count">3<');
    expect(counter.headers["cache-control"]).toContain("no-store");
    // The runtime that answered names itself.
    yield* getWhen(`${url}/__runtime`, "BunnyCDN");
    // The app's own not-found page, with a real 404.
    yield* getWhen(`${url}/not-a-page`, 'id="page">NotFound<', 404);

    const zone = yield* core.getPullZone({ id: pullZoneId! }).pipe(Effect.provide(BunnyApi));
    expect(zone.MiddlewareScriptId).toBe(scriptId);
  }),
  { timeout: 120_000 },
);

test(
  "hashed assets and public files come from the storage zone",
  Effect.gen(function* () {
    const url = yield* base;
    const home = yield* getWhen(`${url}/`, 'id="page">Home<');
    const script = home.body.match(/<script[^>]+src="([^" ]+)"/);
    expect(script).not.toBeNull();
    const js = yield* getWhen(new URL(script![1]!, `${url}/`).href);
    expect(js.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    yield* getWhen(`${url}/robots.txt`, "User-agent: *");
  }),
  { timeout: 120_000 },
);

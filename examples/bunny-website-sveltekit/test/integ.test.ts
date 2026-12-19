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
  "the Edge Script renders the home page behind the pull zone",
  Effect.gen(function* () {
    const url = yield* base;
    const { pullZoneId, scriptId } = yield* stack;
    expect(new URL(url).hostname).toMatch(/\.b-cdn\.net$/);
    // The `GREETING` script variable, read via `process.env` in the server
    // `load`: the script rendered the page at request time.
    const home = yield* getWhen(`${url}/`, "Hello from SvelteKit on bunny.net!");
    expect(home.headers["cdn-pullzone"]).toBe(String(pullZoneId));
    expect(home.body).toContain("SvelteKit on bunny.net");

    const zone = yield* core.getPullZone({ id: pullZoneId! }).pipe(Effect.provide(BunnyApi));
    expect(zone.MiddlewareScriptId).toBe(scriptId);
  }),
  { timeout: 120_000 },
);

test(
  "serves the prerendered about page from the storage zone",
  Effect.gen(function* () {
    const url = yield* base;
    const about = yield* getWhen(`${url}/about`, "served from a storage zone");
    expect(about.headers["content-type"]).toContain("text/html");
    // A stored file: the edge keeps it until the next deploy purges it.
    expect(about.headers["cache-control"]).toContain("s-maxage=31536000");
  }),
  { timeout: 120_000 },
);

test(
  "compiles tailwind from vite.config.ts",
  Effect.gen(function* () {
    const url = yield* base;
    const home = yield* getWhen(`${url}/`, "text-3xl");
    // The stylesheet Vite emitted through the project's own vite.config.ts
    // (the @tailwindcss/vite plugin), served from the storage zone.
    const match = home.body.match(/\/_app\/immutable\/assets\/[^"']+\.css/);
    expect(match).not.toBeNull();
    const css = yield* getWhen(`${url}${match![0]}`, ".text-3xl");
    expect(css.body).toContain(".font-bold");
    expect(css.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  }),
  { timeout: 120_000 },
);

test(
  "serves a static asset from static/",
  Effect.gen(function* () {
    const url = yield* base;
    const robots = yield* getWhen(`${url}/robots.txt`, "User-agent: *");
    expect(robots.body).toContain("Allow: /");
  }),
  { timeout: 120_000 },
);

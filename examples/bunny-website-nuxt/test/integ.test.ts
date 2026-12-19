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

/** GET `url` until it answers 200 with `expected` in the body: a new `*.b-cdn.net` host takes a few seconds. */
const getWhen = (url: string, expected = "") =>
  HttpClient.get(url).pipe(
    Effect.flatMap((res) =>
      res.status === 200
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
    const home = yield* getWhen(`${url}/`, "Hello from Nuxt on bunny.net!");
    expect(home.headers["cdn-pullzone"]).toBe(String(pullZoneId));
    // Rendered per request: the edge never keeps it.
    expect(home.headers["cache-control"]).toContain("no-store");

    const zone = yield* core.getPullZone({ id: pullZoneId! }).pipe(Effect.provide(BunnyApi));
    expect(zone.MiddlewareScriptId).toBe(scriptId);
  }),
  { timeout: 120_000 },
);

test(
  "the server route reads the script variable",
  Effect.gen(function* () {
    const url = yield* base;
    const api = yield* getWhen(`${url}/api/hello`);
    expect(JSON.parse(api.body)).toEqual({ greeting: "Hello from Nuxt on bunny.net!" });
  }),
  { timeout: 120_000 },
);

test(
  "the storage zone serves the files of the client directory",
  Effect.gen(function* () {
    const url = yield* base;
    // Rendered at build time: the edge keeps it until the next deploy purges it.
    const page = yield* getWhen(`${url}/about`);
    expect(page.headers["cache-control"]).toContain("s-maxage=31536000");
    const file = yield* getWhen(`${url}/robots.txt`, "User-agent: *");
    expect(file.headers["cache-control"]).toContain("s-maxage=31536000");
  }),
  { timeout: 120_000 },
);

test(
  "the Tailwind stylesheet from the project's own config is served",
  Effect.gen(function* () {
    const url = yield* base;
    // The framework links the compiled stylesheet or inlines it; either way
    // the rule exists only if the @tailwindcss/vite plugin ran.
    const home = yield* getWhen(`${url}/`, "text-3xl");
    const links = [...home.body.matchAll(/href="([^"]+\.css)"/g)].map((match) => match[1]!);
    let css = [...home.body.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1]!)
      .join("\n");
    for (const link of links) {
      const sheet = yield* getWhen(new URL(link, `${url}/`).href, "{");
      // A content-hashed file: browsers keep it for a year.
      expect(sheet.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      css += sheet.body;
    }
    expect(css).toContain(".text-3xl");
  }),
  { timeout: 120_000 },
);

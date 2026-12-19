import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as containers from "@distilled.cloud/bunny/containers";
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

// `next build`, the image build and push, the container's first start, a
// storage zone, an Edge Script, a pull zone and the upload.
const stack = beforeAll(deploy(Stack), { timeout: 600_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs?.applicationId === undefined) return;
    const status = yield* containers.getApplication({ appId: outputs.applicationId }).pipe(
      Effect.as("found"),
      Effect.catchTag(["ApplicationNotFound", "NotFound"], () => Effect.succeed("gone")),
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

/** GET `url` until it answers 200: a new pull zone and container serve within seconds. */
const getOk = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(url).pipe(
      Effect.flatMap((res) =>
        res.status === 200
          ? Effect.map(res.text, (body) => ({ body, headers: res.headers }))
          : Effect.fail(new Error(`HTTP ${res.status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 30 }),
    );
  });

const base = Effect.map(stack, ({ url }) => {
  if (!url) throw new Error("expected the site to expose a url");
  return String(url).replace(/\/+$/, "");
});

test(
  "the pull zone serves the page the container rendered",
  Effect.gen(function* () {
    const url = yield* base;
    expect(new URL(url).hostname).toMatch(/\.b-cdn\.net$/);
    const home = yield* getOk(`${url}/`);
    expect(home.body).toContain("Next.js on bunny.net");
    // `GREETING` from alchemy.run.ts, read from `process.env` by the
    // force-dynamic page: the container rendered it at request time.
    expect(home.body).toContain("Hello from Next.js on bunny.net!");
    expect(home.headers["server"]).toMatch(/^BunnyCDN-/);
  }),
  { timeout: 180_000 },
);

test(
  "serves the dynamic API route",
  Effect.gen(function* () {
    const url = yield* base;
    const api = yield* getOk(`${url}/api/hello`);
    expect(JSON.parse(api.body)).toEqual({ hello: "world" });
  }),
  { timeout: 180_000 },
);

test(
  "the container sees the site's host, and the edge keeps a prerendered page",
  Effect.gen(function* () {
    const url = yield* base;
    const host = yield* getOk(`${url}/api/host`);
    expect(JSON.parse(host.body)).toEqual({ host: new URL(url).host });
    const about = yield* getOk(`${url}/about`);
    expect(about.body).toContain("About this site");
    expect(about.headers["cache-control"]).toContain("s-maxage");
  }),
  { timeout: 180_000 },
);

test(
  "the compiled stylesheet and public files come from the storage zone",
  Effect.gen(function* () {
    const url = yield* base;
    const home = yield* getOk(`${url}/`);
    // Next.js links the compiled stylesheet from under /_next/static/.
    const match = home.body.match(/\/_next\/static\/[^"']+\.css/);
    expect(match).not.toBeNull();
    const css = yield* getOk(`${url}${match![0]}`);
    expect(css.body).toContain(".text-3xl");
    expect(css.headers["cache-control"]).toContain("immutable");
    const robots = yield* getOk(`${url}/robots.txt`);
    expect(robots.body).toContain("User-agent: *");
  }),
  { timeout: 180_000 },
);

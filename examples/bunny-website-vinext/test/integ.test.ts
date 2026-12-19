import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// The vinext build, a storage zone, an Edge Script, a pull zone and the upload.
const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 120_000 });

/** GET `url` until it answers 200: a new pull zone serves within seconds. */
const getOk = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(url).pipe(
      Effect.flatMap((res) =>
        res.status === 200
          ? Effect.map(res.text, (body) => ({ body, headers: res.headers }))
          : Effect.fail(new Error(`HTTP ${res.status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 25 }),
    );
  });

const base = Effect.map(stack, ({ url }) => {
  if (!url) throw new Error("expected the site to expose a url");
  return String(url).replace(/\/+$/, "");
});

test(
  "the pull zone serves the page the Edge Script rendered",
  Effect.gen(function* () {
    const url = yield* base;
    expect(new URL(url).hostname).toMatch(/\.b-cdn\.net$/);
    const home = yield* getOk(`${url}/`);
    expect(home.body).toContain("Hello from vinext on bunny.net!");
    expect(home.body).toContain("Styled with Tailwind CSS");
    expect(home.headers["server"]).toMatch(/^BunnyCDN-/);
  }),
  { timeout: 120_000 },
);

test(
  "the route handler reads the Edge Script's variable",
  Effect.gen(function* () {
    const url = yield* base;
    const api = yield* getOk(`${url}/api/hello?name=Alchemy`);
    // `GREETING` from alchemy.run.ts exists only on the script.
    expect(JSON.parse(api.body)).toEqual({
      name: "Alchemy",
      greeting: "Hello from vinext on an Edge Script!",
    });
  }),
  { timeout: 120_000 },
);

test(
  "serves the ISR page",
  Effect.gen(function* () {
    const url = yield* base;
    const isr = yield* getOk(`${url}/isr`);
    expect(isr.body).toContain("revalidate 60s");
  }),
  { timeout: 120_000 },
);

test(
  "the compiled stylesheet and public files come from the storage zone",
  Effect.gen(function* () {
    const url = yield* base;
    const home = yield* getOk(`${url}/`);
    const link = home.body.match(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/);
    expect(link).not.toBeNull();
    const css = yield* getOk(new URL(link![1]!, `${url}/`).href);
    expect(css.body).toContain(".text-3xl");
    expect(css.headers["cache-control"]).toContain("immutable");
    const robots = yield* getOk(`${url}/robots.txt`);
    expect(robots.body).toContain("User-agent:");
  }),
  { timeout: 120_000 },
);

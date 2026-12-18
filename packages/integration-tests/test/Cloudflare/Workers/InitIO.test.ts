import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import StartupIOWorker from "./fixtures/init-io/startup-io-worker.ts";
import StartupWorker from "./fixtures/init-io/startup-worker.ts";
import InitIOWorker from "./fixtures/init-io/worker.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const Stack = Alchemy.Stack(
  "InitIOTestStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* InitIOWorker;
    const startup = yield* StartupWorker;
    const startupIO = yield* StartupIOWorker;
    return {
      url: worker.url.as<string>(),
      startupUrl: startup.url.as<string>(),
      startupIOUrl: startupIO.url.as<string>(),
    };
  }),
);

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

interface InitIOBody {
  nonce: string;
  traceLength: number;
  hasUag: boolean;
  initFetches: number;
}

class WorkerNotReady extends Data.TaggedError("WorkerNotReady")<{
  status: number;
}> {}

/**
 * Pins the init-phase I/O contract: one-shot async I/O in a Layer build
 * (here a real `fetch` of cloudflare.com/cdn-cgi/trace) runs exactly once
 * per isolate, and the cached plain value serves every event — sequential
 * and concurrent. A regression to per-event builds would report
 * `initFetches > 1` and a fresh `nonce` per request; a broken cross-request
 * build would fail the concurrent batch outright.
 */
/** GET `url` once it serves a 200, decoding the JSON body. */
const getJson = <Body>(url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.get(url).pipe(
      Effect.flatMap((res) =>
        res.status === 200
          ? Effect.succeed(res)
          : Effect.fail(new WorkerNotReady({ status: res.status })),
      ),
      Effect.retry({
        while: (e) => e._tag === "WorkerNotReady",
        schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
      }),
    );
    return (yield* res.json) as unknown as Body;
  }).pipe(Effect.orDie);

test(
  "async I/O in a layer build runs once per isolate and serves every event",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const get = getJson<InitIOBody>(url);

    const first = yield* get;
    const second = yield* get;
    const concurrent = yield* Effect.all(
      Array.from({ length: 6 }, () => get),
      { concurrency: "unbounded" },
    );

    for (const body of [first, second, ...concurrent]) {
      // The layer's fetch really ran and produced a usable value...
      expect(body.hasUag).toBe(true);
      expect(body.traceLength).toBeGreaterThan(0);
      expect(body.nonce).toMatch(/^[0-9a-f-]{36}$/);
      // ...exactly once on whichever isolate served this event, no matter
      // how many events that isolate has handled.
      expect(body.initFetches).toBe(1);
    }
  }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

/**
 * `prewarm` runs Construction while the entry module evaluates,
 * in the isolate's global scope, so no request pays for it.
 */
test(
  "prewarm constructs the Worker in the isolate's global scope",
  Effect.gen(function* () {
    const { startupUrl } = yield* stack;
    const body = yield* getJson<{ constructedAtStartup: boolean; servedAtStartup: boolean }>(
      startupUrl,
    );
    expect(body).toEqual({ constructedAtStartup: true, servedAtStartup: false });
  }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

/**
 * A Construction that does I/O can't finish at startup, where Workers refuse
 * I/O: it runs again on the first event and serves it.
 */
test(
  "prewarm falls back to the first event when Construction does I/O",
  Effect.gen(function* () {
    const { startupIOUrl } = yield* stack;
    const body = yield* getJson<{ constructedAtStartup: boolean; hasUag: boolean }>(startupIOUrl);
    expect(body).toEqual({ constructedAtStartup: false, hasUag: true });
  }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

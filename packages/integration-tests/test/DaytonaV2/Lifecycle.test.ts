import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import LifecycleHost from "./fixtures/lifecycle/host.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: DaytonaV2.providers(),
});

/**
 * Run one host scenario: start it once, then poll for its result. A scenario
 * creates and deletes sandboxes, so neither its start nor its test is retried
 * (`retry: 0`); only the wait for a fresh preview URL to serve is. The host
 * also refuses a second start while a run is going.
 */
const runScenario = (base: string, name: string) =>
  Effect.gen(function* () {
    const raw = yield* HttpClient.HttpClient;
    const client = HttpClient.filterStatusOk(raw);
    const at = (path: string) => new URL(path, base).toString();
    yield* client
      .get(base)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }));
    // 202 starts the scenario; 409 means it is already running, so poll that one.
    const start = yield* raw.get(at(`/start/${name}`));
    if (start.status !== 202 && start.status !== 409) {
      return yield* Effect.die(
        new Error(`starting ${name} answered ${start.status}: ${yield* start.text}`),
      );
    }
    const job = (yield* client.get(at(`/result/${name}`)).pipe(
      Effect.flatMap((r) => r.json),
      Effect.repeat({
        schedule: Schedule.spaced("5 seconds"),
        until: (r) => (r as { done?: boolean }).done === true,
        times: 50,
      }),
    )) as { done: boolean; value?: Record<string, unknown>; error?: string };
    if (job.error !== undefined)
      return yield* Effect.die(new Error(`${name} failed:\n${job.error}`));
    if (!job.done) return yield* Effect.die(new Error(`${name} didn't finish in time`));
    return job.value ?? {};
  });

// The host mints its keys at deploy, which needs a signed-in profile.
const Stack = Alchemy.Stack(
  "DaytonaV2LifecycleStack",
  { providers: DaytonaV2.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* LifecycleHost;
    return { url: host.url.as<string>() };
  }),
);

const host = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

describe("DaytonaV2 runtime lifecycle", { tags: ["provider:daytona-v2", "live"] }, () => {
  test(
    "getOrCreate converges concurrent callers on one sandbox and starts it again after a stop",
    Effect.gen(function* () {
      const { url } = yield* host;
      const result = yield* runScenario(url, "get-or-create");
      expect(result).toMatchObject({
        same: true,
        found: true,
        restartedSame: true,
        restartedWorks: true,
      });
      yield* Effect.logInfo(`getOrCreate start after stop: ${result.startMs} ms`);
    }),
    { timeout: 300_000, retry: 0 },
  );

  test(
    "an image's CMD runs on every boot, including after stop and start",
    Effect.gen(function* () {
      const { url } = yield* host;
      const result = yield* runScenario(url, "entrypoint");
      expect(result).toMatchObject({ before: 1, after: 2, ready: true });
    }),
    { timeout: 300_000, retry: 0 },
  );

  test(
    "a secret reaches only its allowed hosts, and the sandbox sees a placeholder",
    Effect.gen(function* () {
      const { url } = yield* host;
      expect(yield* runScenario(url, "secret")).toMatchObject({
        placeholder: true,
        delivered: true,
        otherHostBlocked: true,
        secretDeleted: "deleted",
        secretGone: true,
      });
    }),
    { timeout: 300_000, retry: 0 },
  );

  test.skipIf(!!process.env.FAST)(
    "start times: cold from an image, from a memory snapshot, and resume from pause",
    Effect.gen(function* () {
      const { url } = yield* host;
      const timings = yield* runScenario(url, "timings");
      expect(timings.coldMs).toBeTypeOf("number");
      expect(timings.snapshotMs).toBeTypeOf("number");
      expect(timings.resumeMs).toBeTypeOf("number");
      yield* Effect.logInfo(`start times (ms): ${JSON.stringify(timings)}`);
    }),
    { timeout: 300_000, retry: 0 },
  );
});

import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ComputerUseHost from "./fixtures/computer-use/host.ts";
import { CuTarget } from "./fixtures/computer-use/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: DaytonaV2.providers(),
});

// Creating a sandbox with a `desktop` is a per-organization feature. Set
// DAYTONA_TEST_DESKTOP_CREATE=1 on an organization that has it to deploy one;
// otherwise the probe below pins the typed rejection. Computer use itself
// needs no feature: the suite further down starts a desktop on demand.
const desktopCreate = !!process.env.DAYTONA_TEST_DESKTOP_CREATE;

const DesktopSandbox = DaytonaV2.Sandbox("CuDesktop", { desktop: {}, cpu: 1, memoryMib: 2048 });

test.provider.skipIf(desktopCreate)(
  "an organization without desktop creates rejects a desktop sandbox with FeatureNotEnabled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack.deploy(DesktopSandbox).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(sandboxes.FeatureNotEnabled);
      expect(refused).toMatchObject({ feature: "desktop" });
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

/** A sandbox that is not deleted, read out of band. */
const findSandbox = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) =>
      s.status === "deleted" || s.status === "deleting" || s.status === "lost" ? undefined : s,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

test.provider.skipIf(!desktopCreate)(
  "a sandbox created with a desktop records its XFCE settings and is deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const sandbox = yield* stack.deploy(DesktopSandbox);
      const observed = yield* findSandbox(sandbox.sandboxId);
      expect(observed?.desktop).toEqual({
        environment: "xfce",
        resolution: { width: 1280, height: 720 },
      });
      yield* stack.destroy();
      expect(yield* findSandbox(sandbox.sandboxId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// The host mints its ConnectSandbox key at deploy, which needs a signed-in profile.
const Stack = Alchemy.Stack(
  "DaytonaV2ToolboxComputerUseStack",
  { providers: DaytonaV2.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* CuTarget;
    const host = yield* ComputerUseHost;
    return { url: host.url.as<string>() };
  }),
);

const deployed = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

/**
 * Run one host scenario: start it once, then poll for its result. Scenarios
 * drive one shared desktop, so neither a start nor a test is retried
 * (`retry: 0`); only the wait for a fresh preview URL to serve is. The host
 * also refuses a second start while a run is going.
 */
const runScenario = (name: string) =>
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const raw = yield* HttpClient.HttpClient;
    const client = HttpClient.filterStatusOk(raw);
    const at = (path: string) => new URL(path, url).toString();
    yield* client
      .get(url)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));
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
        schedule: Schedule.spaced("2 seconds"),
        until: (r) => (r as { done?: boolean }).done === true,
        times: 60,
      }),
    )) as { done: boolean; value?: Record<string, unknown>; error?: string };
    if (job.error !== undefined)
      return yield* Effect.die(new Error(`${name} failed:\n${job.error}`));
    if (!job.done) return yield* Effect.die(new Error(`${name} didn't finish in time`));
    return job.value ?? {};
  });

describe(
  "DaytonaV2 toolbox computer use",
  { tags: ["provider:daytona-v2", "live"], sequential: true },
  () => {
    test(
      "the desktop starts and reports its status, processes and display",
      Effect.gen(function* () {
        const result = yield* runScenario("desktop");
        expect(result).toMatchObject({
          desktop: "ready",
          status: "active",
          environment: "xfce",
          resolution: { width: 1280, height: 720 },
          allRunning: true,
          displays: 1,
          display: { width: 1280, height: 720, x: 0, y: 0 },
        });
        expect(result.processCount).toBeGreaterThan(0);
      }),
      { timeout: 180_000, retry: 0 },
    );

    test(
      "screenshots: a full PNG the display's size, a region, and a compressed JPEG",
      Effect.gen(function* () {
        const result = yield* runScenario("screenshot");
        const full = result.full as { bytes: number; sizeBytes: number };
        expect(result).toMatchObject({
          full: { format: "png", width: 1280, height: 720 },
          region: { format: "png", width: 200, height: 100 },
          jpeg: { format: "jpeg" },
        });
        expect(full.bytes).toBeGreaterThan(1_000);
        expect(full.sizeBytes).toBe(full.bytes);
        const jpeg = result.jpeg as { bytes: number; sizeBytes: number };
        expect(jpeg.sizeBytes).toBe(jpeg.bytes);
      }),
      { timeout: 180_000, retry: 0 },
    );

    test(
      "the mouse moves, clicks, drags and scrolls, and its position reads back",
      Effect.gen(function* () {
        expect(yield* runScenario("mouse")).toEqual({
          moved: { x: 321, y: 234 },
          afterMove: { x: 321, y: 234 },
          cursorInScreenshot: { x: 321, y: 234 },
          clicked: { x: 400, y: 300 },
          afterClick: { x: 400, y: 300 },
          dragged: { x: 500, y: 420 },
          afterDrag: { x: 500, y: 420 },
          scrolled: true,
          afterScroll: { x: 640, y: 360 },
        });
      }),
      { timeout: 180_000, retry: 0 },
    );

    test(
      "the keyboard types a command into a terminal window, runs it, and closes it with a hotkey",
      Effect.gen(function* () {
        expect(yield* runScenario("keyboard")).toMatchObject({
          terminal: expect.stringMatching(/^(xterm|xfce4-terminal)$/),
          window: { titled: true, width: true },
          typed: "typed-by-cu",
          closed: true,
        });
      }),
      { timeout: 180_000, retry: 0 },
    );

    test(
      "a recording starts, stops, is listed and is deleted",
      Effect.gen(function* () {
        const result = yield* runScenario("recording");
        expect(result).toMatchObject({
          startedStatus: "recording",
          labelled: true,
          finalStatus: "completed",
          hasEnd: true,
          listed: true,
          gone: true,
        });
        expect(result.sizeBytes).toBeGreaterThan(0);
      }),
      { timeout: 180_000, retry: 0 },
    );

    test(
      "the desktop stops, and display calls then answer DesktopNotReady",
      Effect.gen(function* () {
        expect(yield* runScenario("stop")).toEqual({
          message: true,
          desktop: "not_started",
          status: "inactive",
          displayRefused: true,
        });
      }),
      { timeout: 180_000, retry: 0 },
    );
  },
);

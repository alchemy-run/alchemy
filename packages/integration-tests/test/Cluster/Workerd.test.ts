import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import { conformanceTests, hostedConfig, get, waitForReady } from "./conformance.ts";
import Front from "./fixtures/workerd/front.ts";
import { Lives } from "./fixtures/workerd/index.ts";
import { scheduledConformanceTests } from "./scheduled-conformance.ts";
import { workflowConformanceTests } from "./workflow-conformance.ts";

const testOptions = {
  providers: Layer.mergeAll(Docker.providers(), Workerd.providers(), Cluster.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClusterWorkerd", import.meta.url);

let baseUrl = "";

/**
 * The stack, with `generation` served to the Config a hosted class reads:
 * deploying another generation gives the nodes a new image.
 */
const deploy = (generation: string) =>
  Effect.gen(function* () {
    const ambient = yield* ConfigProvider.ConfigProvider;
    return yield* sharedStack.deploy(
      Effect.gen(function* () {
        const front = yield* Front;
        return { url: front.url };
      }).pipe(
        Effect.provide(Lives),
        Effect.provide(hostedConfig),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.orElse(
            ConfigProvider.fromUnknown({ CLUSTER_GENERATION: generation }),
            ambient,
          ),
        ),
      ),
    );
  });

// The Effect Cluster conformance cases, against entities, workflows,
// singletons and crons on the Durable Objects of two workerd nodes on the
// local swarm, called from another Worker on those nodes.
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on workerd (Durable Objects)",
  { tags: ["provider:cluster", "provider:workerd", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const { url } = yield* deploy("1");
        expect(url).toBeTruthy();
        baseUrl = String(url).replace(/\/+$/, "");
        yield* waitForReady(baseUrl);
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 300_000 });

    const options = { timeout: 120_000, tags: ["local"] };

    conformanceTests(test as never, {
      stack: sharedStack,
      baseUrl: () => baseUrl,
      kind: "local",
      external: false,
      // An object's alarm rings at the message's time.
      deliverWithinMillis: 5_000,
    });
    workflowConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "local" });
    scheduledConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "local" });

    test(
      "a persisted message too large for the object's storage is refused, and the entity carries on",
      Effect.gen(function* () {
        // workerd's SQLite holds two megabytes in a value.
        expect(yield* get(`${baseUrl}/note/wd-large/3000000`)).toEqual({ tag: "PersistenceError" });
        expect(yield* get(`${baseUrl}/note/wd-large/10`)).toEqual({ value: 10 });
      }),
      options,
    );

    test(
      "every reader of a persisted stream gets every chunk, while it runs and after",
      Effect.gen(function* () {
        const url = `${baseUrl}/countdown/wd-readers/op-1`;
        const [first, second] = yield* Effect.all(
          [get(url), Effect.delay(get(url), "400 millis")],
          { concurrency: 2 },
        );
        expect(first.values).toEqual([1, 2, 3, 4, 5]);
        expect(second.values).toEqual([1, 2, 3, 4, 5]);
        // Once it has finished, the object answers from what it stored.
        const later = yield* get(url);
        expect(later.values).toEqual([1, 2, 3, 4, 5]);
        expect(later.runs).toBe(1);
      }),
      options,
    );

    test(
      "a hundred entities answer at once",
      Effect.gen(function* () {
        const values = yield* Effect.all(
          Array.from({ length: 100 }, (_, i) =>
            get(`${baseUrl}/whoami/wd-fan-${i}`).pipe(Effect.map((body) => body.value as string)),
          ),
          { concurrency: 50 },
        );
        expect(values).toEqual(Array.from({ length: 100 }, (_, i) => `wd-fan-${i}`));
      }),
      options,
    );

    // Last: it rolls the nodes out again.
    test(
      "a deploy keeps held instances, delivers what was scheduled, and keeps singletons running",
      Effect.gen(function* () {
        expect((yield* get(`${baseUrl}/generation/wd-deploy`)).value).toBe("1");
        // An instance held alive, and a message due after the deploy.
        yield* get(`${baseUrl}/pin/wd-deploy`);
        const before: number = (yield* get(`${baseUrl}/built-at/wd-deploy`)).builtAt;
        const at: number = (yield* get(`${baseUrl}/later/wd-deploy/90000`)).at;

        yield* deploy("2");
        // The hosted class reads its new Config once the new nodes serve.
        yield* get(`${baseUrl}/generation/wd-deploy`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (body) => body.value === "2",
            times: 30,
          }),
        );

        // A deploy restarts the nodes one at a time, and an object's alarm
        // starts a held instance again on the node that takes it over.
        // Whichever instance answers, the entity is still held.
        yield* Effect.sleep("15 seconds");
        const after = yield* get(`${baseUrl}/built-at/wd-deploy`);
        expect(after.builtAt).toBeGreaterThanOrEqual(before);
        expect(after.age).toBeGreaterThan(5_000);

        // The message stored before the deploy runs at its time.
        const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        yield* Effect.sleep(Duration.millis(Math.max(0, at - now) + 5_000));
        const ranAt: number = (yield* get(`${baseUrl}/ran-at/wd-deploy`)).value;
        expect(ranAt).toBeGreaterThanOrEqual(at - 1_000);
        expect(ranAt - at).toBeLessThanOrEqual(5_000);
        expect((yield* get(`${baseUrl}/get/wd-deploy`)).value).toBe(5);

        // The singleton beats again on the new version.
        const beats: string[] = yield* get(`${baseUrl}/wf/journal/heartbeat`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (entries: string[]) => entries.length >= 3,
            times: 60,
          }),
        );
        expect(beats.length).toBeGreaterThanOrEqual(3);
      }),
      { timeout: 300_000, tags: ["local"] },
    );
  },
);

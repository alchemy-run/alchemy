/**
 * Pi on Effect Cluster's Durable Object pool: each session is a Durable
 * Object, and `PiCluster.EntityStorage` keeps its conversations in the
 * object's own SQLite.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cluster from "@alchemy.run/effect-cluster";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import PiObjectsFront from "./fixtures/effect-cluster-cloudflare/front.ts";

const testOptions = { providers: Layer.mergeAll(Cloudflare.providers(), Cluster.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "PiObjects", import.meta.url);

let url = "";

interface Session {
  readonly items: ReadonlyArray<unknown>;
}

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;

/** Deploy the stack with `generation` served to the sessions' `PI_GENERATION`. */
const deploy = (generation: string) =>
  Effect.gen(function* () {
    const ambient = yield* ConfigProvider.ConfigProvider;
    return yield* stack.deploy(
      Effect.gen(function* () {
        const front = yield* PiObjectsFront;
        return { url: front.url };
      }).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.orElse(ConfigProvider.fromUnknown({ PI_GENERATION: generation }), ambient),
        ),
      ),
    );
  });

/** GET a route of the front, retried while a fresh workers.dev URL starts serving. */
const get = <T>(path: string, times = 8) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${url}${path}`).pipe(Effect.timeout("60 seconds"));
    if (response.status !== 200) {
      return yield* Effect.fail(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
    }
    return (yield* response.json) as T;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times }));

describe.skipIf(!!process.env.FAST)(
  "Pi on Effect Cluster's Durable Objects",
  {
    tags: ["provider:cluster", "provider:cluster:ai", "provider:pi", "provider:cloudflare", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const deployed = yield* deploy("1");
        url = String(deployed.url).replace(/\/+$/, "");
        yield* get("/ready");
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 300_000 });

    test(
      "a conversation in the object's SQLite outlives the object starting again; one in memory doesn't",
      Effect.gen(function* () {
        const key = fresh("restart");
        const before = yield* get<{ answer: string }>(`/ask/Recorder/${key}?text=first`);
        expect(before.answer).toBe('heard: ["first"]');
        const heard = yield* get<{ answer: string }>(`/ask/Forgetful/${key}?text=first`);
        expect(heard.answer).toBe('heard: ["first"]');

        // A new version of the pool's Worker: each idle object starts again on its next call.
        const generation = fresh("generation");
        yield* deploy(generation);
        yield* get<{ value: string }>("/generation").pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (current) => current.value === generation,
            times: 60,
          }),
        );
        // Cloudflare moves an object to the new version once it has been idle
        // a while (minutes, when it was just used). Reading the control's
        // history adds nothing to it; it is empty once its object started again.
        const control = yield* get<Session>(`/session/Forgetful/${key}`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("45 seconds"),
            until: (session) => session.items.length === 0,
            times: 12,
          }),
        );
        expect(control.items).toHaveLength(0);
        const after = yield* get<{ answer: string }>(`/ask/Recorder/${key}?text=second`);
        expect(after.answer).toBe('heard: ["first","second"]');
      }),
      { timeout: 900_000 },
    );
  },
);

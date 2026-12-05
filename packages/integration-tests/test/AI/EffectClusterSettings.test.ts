import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm, publishedUrl } from "../Docker/Runtime.ts";
import SettingsFront from "./hosted/cluster-settings/front.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Cluster.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "ClusterSettings", import.meta.url);

let url = "";

const get = Effect.fn(function* (path: string) {
  const response = yield* HttpClient.get(`${url}${path}`);
  const body = yield* response.text;
  if (response.status !== 200) return yield* Effect.fail(new Error(`${response.status} ${body}`));
  return JSON.parse(body) as { answer?: string; hasSetting?: boolean };
});

// A process on Effect Cluster entities, on a local Docker runner, called
// from a Docker service through the gateway.
describe.skipIf(!!process.env.FAST)(
  "what a pool-hosted process's Layer reads lands on the runners",
  { tags: ["provider:cluster", "provider:cluster:ai", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const { ports } = yield* stack
          .deploy(
            Effect.gen(function* () {
              const front = yield* SettingsFront;
              return { ports: front.ports };
            }),
          )
          .pipe(
            // The setting is read at deploy, from the deploy's configuration.
            Effect.provide(
              ConfigProvider.layer(ConfigProvider.fromUnknown({ SIGNER_NAME: "the runner" })),
            ),
          );
        url = publishedUrl(ports);
        yield* get("/ready").pipe(
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 60 }),
        );
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 300_000 });

    test(
      "a session answers with the setting, which only its runner holds",
      Effect.gen(function* () {
        // The runners join the cluster a moment after the front serves.
        const { answer } = yield* get("/ask/one?text=hello").pipe(
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 30 }),
        );
        expect(answer).toBe("hello, signed the runner");
        // The front only calls the session: it was given nothing of it.
        expect((yield* get("/env/x")).hasSetting).toBe(false);
      }),
      { timeout: 180_000 },
    );
  },
);

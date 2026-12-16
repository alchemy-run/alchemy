import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterRailway from "@alchemy.run/effect-cluster/Railway";
import * as Railway from "@alchemy.run/railway";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Output from "alchemy/Output";
import { runtimeConfigProvider } from "alchemy/Runtime";
import { envStrings, unpackEnvValue } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import * as State from "alchemy/State";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { railwayApi } from "../Railway/limit.ts";
import {
  checkHostedState,
  checkRunnerState,
  conformanceTests,
  hostedConfig,
  waitForReady,
} from "./conformance.ts";
import Front from "./fixtures/railway/front.ts";
import { Lives } from "./fixtures/railway/index.ts";
import { turnstileLive } from "./fixtures/turnstile-live.ts";
import { testToken } from "./fixtures/turnstile.ts";
import { scheduledConformanceTests } from "./scheduled-conformance.ts";
import { workflowConformanceTests } from "./workflow-conformance.ts";

const testOptions = {
  limit: railwayApi,
  providers: Layer.mergeAll(Railway.providers(), Cluster.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClusterRailway", import.meta.url);

let baseUrl = "";

test.provider(
  "hosted configuration stays redacted through the pool and Railway runner environment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const url = "postgres://localhost/cluster";
      const pool = ClusterRailway.ServicePool("Runners").pipe(
        Layer.provide(Cluster.Database.fromUrl({ url: Redacted.make(url) })),
        Layer.orDie,
      );
      let runner: Railway.Service | undefined;
      // Deploy the cluster resources locally and resolve the Service input
      // against their persisted outputs without provisioning a Railway project.
      yield* stack.deploy(
        Effect.gen(function* () {
          runner = Object.values((yield* Stack).resources).find(Railway.isService);
        }).pipe(
          Effect.provide(
            turnstileLive(import.meta.resolve("./fixtures/railway/turnstile-live.ts"), pool),
          ),
          Effect.provide(hostedConfig),
        ),
        { include: ["Turnstile", "Runners", "RunnersGatewayToken", "DatabaseShardGroups"] },
      );
      yield* checkHostedState(stack, "Runners");
      const state = yield* Effect.flatten(State.State).pipe(Effect.provide(stack.state));
      const at = { stack: stack.name, stage: stack.stage };
      const outputs: Record<string, unknown> = {};
      for (const fqn of yield* state.list(at)) {
        const row = yield* state.get({ ...at, fqn });
        if (!State.isResourceState(row)) continue;
        outputs[fqn] = row.attr;
      }
      const env = yield* Output.evaluate(runner?.Props.env, outputs).pipe(
        Effect.provide(stack.state),
      );
      expect(Redacted.isRedacted(env?.TEST_TOKEN)).toBe(true);
      expect(Redacted.isRedacted(env?.CLUSTER_DATABASE_URL)).toBe(true);
      expect(Redacted.isRedacted(env?.CLUSTER_GATEWAY_TOKEN)).toBe(true);
      const raw = envStrings(env);
      expect(raw.CLUSTER_DATABASE_URL).toBe(url);
      expect(raw.CLUSTER_LISTEN_HOST).toBe("::");
      const decoded = unpackEnvValue(raw.TEST_TOKEN);
      expect(Redacted.isRedacted(decoded) && Redacted.value(decoded)).toBe(testToken);
      const config = yield* Config.Redacted("TEST_TOKEN").pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          runtimeConfigProvider(ConfigProvider.fromUnknown(raw)),
        ),
      );
      expect(Redacted.value(config)).toBe(testToken);
      yield* stack.destroy();
    }),
  { tags: ["provider:cluster", "provider:railway", "local"] },
);

// The Effect Cluster conformance cases, against a Railway Postgres and
// runners on a Railway Service, called from a Railway Service in the same
// project through the pools' public gateways.
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on Railway (Postgres database, Railway Service runners)",
  { tags: ["provider:cluster", "provider:railway", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const { url } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const front = yield* Front;
            return { url: front.url };
          }).pipe(Effect.provide(Lives), Effect.provide(hostedConfig)),
        );
        expect(url).toBeTruthy();
        baseUrl = String(url).replace(/\/+$/, "");
        yield* waitForReady(baseUrl);
      }),
      { timeout: 1_800_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 1_200_000 });

    test(
      "runner inputs keep hosted configuration and cluster credentials redacted",
      checkRunnerState(sharedStack, ["DefaultPool"]),
    );

    conformanceTests(test as never, { stack: sharedStack, baseUrl: () => baseUrl, kind: "live" });
    workflowConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
    scheduledConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
  },
);

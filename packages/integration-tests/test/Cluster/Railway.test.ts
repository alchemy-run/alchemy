import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterRailway from "@alchemy.run/effect-cluster/Railway";
import * as Railway from "@alchemy.run/railway";
import { RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/railway/Credentials";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { Query } from "@distilled.cloud/core/query";
import { GraphQLLive, Railway as RailwayApi } from "@distilled.cloud/railway";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { railwayApi } from "../Railway/limit.ts";
import { suiteProject } from "../Railway/suiteProject.ts";
import { conformanceTests, waitForReady } from "./conformance.ts";
import Front from "./fixtures/railway/front.ts";
import { Lives } from "./fixtures/railway/index.ts";
import { scheduledConformanceTests } from "./scheduled-conformance.ts";
import { workflowConformanceTests } from "./workflow-conformance.ts";

const testOptions = {
  limit: railwayApi,
  providers: Layer.mergeAll(Railway.providers(), Cluster.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClusterRailway", import.meta.url);

let baseUrl = "";

const distilled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(Layer.merge(GraphQLLive, fromAuthProvider().pipe(Layer.provide(RailwayAuth)))),
  );

const readService = Query.fn((id: string) => {
  const service = RailwayApi.service({ id });
  return { id: service.id, name: service.name, deletedAt: service.deletedAt };
});
const deleteService = Query.fn((id: string) => RailwayApi.serviceDelete({ id }));
const deleteVolume = Query.fn((volumeId: string) => RailwayApi.volumeDelete({ volumeId }));

/** A Railway service name scoped to the test stage: lowercase, at most 32 characters. */
const stageName = (stage: string, suffix: string) =>
  `${suffix}-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 32).replace(/-+$/, "");

test.provider(
  "ClusterRailway.Database names its Postgres and keeps it when retained",
  (stack) =>
    Effect.gen(function* () {
      const name = stageName(stack.stage, "cluster-db");
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          // The suite's project is not a stack resource, so destroy leaves it alone.
          const project = yield* suiteProject;
          const database = yield* Effect.service(Cluster.Database.Database).pipe(
            Effect.provide(ClusterRailway.Database("RetainedDb", { project, name, retain: true })),
          );
          return { url: database.url };
        }),
      );
      // Runners reach the database at its name on the private network.
      expect(Redacted.isRedacted(deployed.url)).toBe(true);
      if (Redacted.isRedacted(deployed.url)) {
        expect(Redacted.value(deployed.url)).toContain(`@${name}.railway.internal:`);
      }

      const provider = yield* Provider.findProvider(Railway.Postgres);
      const postgres = (yield* provider.list()).find((row) => row.name === name);
      expect(postgres).toBeDefined();
      const { serviceId, volumeId } = postgres!;
      // Retained resources outlive the stack: remove them out-of-band whatever happens.
      yield* Effect.addFinalizer(() =>
        distilled(
          deleteService(serviceId).pipe(Effect.andThen(deleteVolume(volumeId)), Effect.ignore),
        ),
      );
      expect((yield* distilled(readService(serviceId))).name).toEqual(name);

      yield* stack.destroy();

      const kept = yield* distilled(readService(serviceId));
      expect(kept.name).toEqual(name);
      expect(kept.deletedAt).toBeNull();
    }),
  {
    tags: ["provider:cluster", "provider:railway", "provider:railway:postgres", "live"],
    timeout: 300_000,
  },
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
          }).pipe(Effect.provide(Lives)),
        );
        expect(url).toBeTruthy();
        baseUrl = String(url).replace(/\/+$/, "");
        yield* waitForReady(baseUrl);
      }),
      { timeout: 1_800_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 1_200_000 });

    conformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
    workflowConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
    scheduledConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
  },
);

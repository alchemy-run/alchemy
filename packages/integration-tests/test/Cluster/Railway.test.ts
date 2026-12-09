import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterRailway from "@alchemy.run/effect-cluster/Railway";
import * as Railway from "@alchemy.run/railway";
import { RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/railway/Credentials";
import { environmentVolumes, projectServices } from "@alchemy.run/railway/GraphQL";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { GraphQLLive } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { railwayApi } from "../Railway/limit.ts";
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

const findServices = (projectId: string, environmentId: string, name: string) =>
  Effect.gen(function* () {
    const services = yield* projectServices(projectId, (service) => ({
      id: service.id,
      name: service.name,
      deletedAt: service.deletedAt,
    }));
    const volumes = yield* environmentVolumes(environmentId, projectId, (volume) => ({
      serviceId: volume.serviceId,
      volumeId: volume.volumeId,
      deletedAt: volume.deletedAt,
    }));
    return services
      .filter((service) => service.name === name && service.deletedAt == null)
      .map((service) => ({
        serviceId: service.id,
        volumeIds: volumes
          .filter((volume) => volume.serviceId === service.id && volume.deletedAt == null)
          .map((volume) => volume.volumeId),
      }));
  });

const stageName = (stage: string, suffix: string) =>
  `${suffix}-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 32).replace(/-+$/, "");

test.provider(
  "ClusterRailway.Database names its Postgres and keeps it when retained",
  (stack) =>
    Effect.gen(function* () {
      const name = stageName(stack.stage, "cluster-db");
      // The test's own project and a second environment in it, passed to the
      // database as declarations: their ids are still Outputs there.
      const project = Railway.Project("RetainProject", {});
      const environment = Railway.Environment("RetainEnvironment", { project });
      const ids = Effect.gen(function* () {
        return {
          projectId: (yield* project).projectId,
          environmentId: (yield* environment).environmentId,
        };
      });
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const database = yield* Effect.service(Cluster.Database.Database).pipe(
            Effect.provide(
              ClusterRailway.Database("RetainedDb", { project, environment, name, retain: true }),
            ),
          );
          return { url: database.url, ...(yield* ids) };
        }),
      );
      const { projectId, environmentId } = deployed;
      expect(Redacted.isRedacted(deployed.url)).toBe(true);
      if (Redacted.isRedacted(deployed.url)) {
        expect(Redacted.value(deployed.url)).toContain(`@${name}.railway.internal:`);
      }
      const services = yield* distilled(findServices(projectId, environmentId, name));
      expect(services).toHaveLength(1);
      const [{ serviceId, volumeIds }] = services;
      expect(volumeIds).toHaveLength(1);

      const redeployed = yield* stack.deploy(ids);
      expect(redeployed).toEqual({ projectId, environmentId });
      expect(yield* distilled(findServices(projectId, environmentId, name))).toEqual([
        { serviceId, volumeIds },
      ]);

      // Deleting the project deletes the retained database with it.
      yield* stack.destroy();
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

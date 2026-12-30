import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterRailway from "@alchemy.run/effect-cluster/Railway";
import * as Railway from "@alchemy.run/railway";
import { RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/railway/Credentials";
import { environmentVolumes, projectServices } from "@alchemy.run/railway/GraphQL";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { Query } from "@distilled.cloud/core/query";
import { GraphQLLive, Railway as RailwayApi } from "@distilled.cloud/railway";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { runtimeConfigProvider } from "alchemy/Runtime";
import { envStrings, unpackEnvValue } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import * as State from "alchemy/State";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { getCurrentVersion } from "effect/Version";
import { railwayApi } from "../Railway/limit.ts";
import { suitePartition } from "../Railway/suiteProject.ts";
import { waitUntilVolumeGone } from "../Railway/waitUntilVolumeGone.ts";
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
  "the Railway runner installs external packages and keeps hosted configuration redacted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const url = "postgres://localhost/cluster";
      const pool = ClusterRailway.ServicePool("Runners", {
        // sql-pg needs Effect: install it too, so the runner shares one copy.
        build: { install: { "@effect/sql-pg": "*", effect: getCurrentVersion() } },
      }).pipe(Layer.provide(Cluster.Database.fromUrl({ url: Redacted.make(url) })), Layer.orDie);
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
      const dir = yield* Output.evaluate(runner?.Props.context, outputs).pipe(
        Effect.provide(stack.state),
      );
      if (!dir) return yield* Effect.die("expected a Railway runner build context");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const read = (file: string) => fs.readFileString(path.join(dir, file));
      const manifest = JSON.parse(yield* read("package.json"));
      expect(manifest.dependencies).toEqual({
        "@effect/sql-pg": expect.stringMatching(/^\d+\.\d+\.\d+/),
        effect: getCurrentVersion(),
      });
      // Railway hashes the context's files, so the lockfile must be in one.
      expect(manifest.alchemyLockfile).toEqual(expect.any(String));
      expect(yield* read("runner.mjs")).toContain('from "@effect/sql-pg"');
      expect(yield* read("Dockerfile")).toContain(
        "COPY package.json /app/package.json\nRUN npm install --omit=dev",
      );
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

const distilled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(Layer.merge(GraphQLLive, fromAuthProvider().pipe(Layer.provide(RailwayAuth)))),
  );

const liveDatabases = (projectId: string, environmentId: string) =>
  Effect.gen(function* () {
    const services = yield* projectServices(projectId, (service) => ({
      id: service.id,
      name: service.name,
      deletedAt: service.deletedAt,
    }));
    const volumes = yield* environmentVolumes(environmentId, projectId, (volume) => ({
      volumeInstanceId: volume.id,
      volumeId: volume.volumeId,
      serviceId: volume.serviceId,
      deletedAt: volume.deletedAt,
    }));
    return services
      .filter((service) => service.deletedAt == null)
      .map((service) => ({
        serviceId: service.id,
        name: service.name,
        volumes: volumes
          .filter((volume) => volume.serviceId === service.id && volume.deletedAt == null)
          .map(({ volumeInstanceId, volumeId }) => ({ volumeInstanceId, volumeId })),
      }));
  }).pipe(distilled);

const volumeGone = (volumeInstanceId: string) =>
  waitUntilVolumeGone(volumeInstanceId).pipe(distilled);

const readProjectDeletedAt = Query.fn((id: string) => ({
  deletedAt: RailwayApi.project({ id }).deletedAt,
}));

const deleteProject = Query.fn((id: string) => RailwayApi.projectDelete({ id }));

const projectGone = (projectId: string) =>
  readProjectDeletedAt(projectId).pipe(
    Effect.map((project) => (project.deletedAt != null ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
    distilled,
  );

const urlOf = <R>(database: Layer.Layer<Cluster.Database.Database, never, R>) =>
  Effect.service(Cluster.Database.Database).pipe(
    Effect.provide(database),
    Effect.map((db) => db.url),
  );

const privateHost = (url: unknown) =>
  Redacted.isRedacted(url) ? new URL(String(Redacted.value(url))).hostname : undefined;

const serviceAt = <S extends { name: string }>(services: ReadonlyArray<S>, url: unknown) =>
  services.find((service) => `${service.name}.railway.internal` === privateHost(url));

const railwayProject = (network: unknown) =>
  Predicate.hasProperty(network, "project") &&
  Predicate.hasProperty(network.project, "projectId") &&
  Predicate.hasProperty(network.project, "environmentId") &&
  Predicate.isString(network.project.projectId) &&
  Predicate.isString(network.project.environmentId)
    ? { projectId: network.project.projectId, environmentId: network.project.environmentId }
    : undefined;

const databaseTags = ["provider:cluster", "provider:railway", "provider:railway:postgres", "live"];

test.provider(
  "ClusterRailway.Database renames its Postgres in place, to a name given as an Output",
  (stack) =>
    Effect.gen(function* () {
      const deploy = (renamed: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const { project, environment } = yield* suitePartition;
            const url = yield* urlOf(
              ClusterRailway.Database("RenamedDb", {
                project,
                environment,
                name: renamed
                  ? environment.environmentId.pipe(
                      Output.map((id) => `cluster-db-${id.slice(0, 8)}`),
                    )
                  : undefined,
              }),
            );
            return { projectId: project.projectId, environmentId: environment.environmentId, url };
          }),
        );
      yield* stack.destroy();

      const created = yield* deploy(false);
      const { projectId, environmentId } = created;
      const database = serviceAt(yield* liveDatabases(projectId, environmentId), created.url);
      expect(database?.volumes).toHaveLength(1);

      const renamed = yield* deploy(true);
      const renamedName = `cluster-db-${environmentId.slice(0, 8)}`;
      expect(privateHost(renamed.url)).toBe(`${renamedName}.railway.internal`);
      const afterRename = yield* liveDatabases(projectId, environmentId);
      expect(afterRename).toContainEqual({ ...database, name: renamedName });
      expect(afterRename.map((service) => service.name)).not.toContain(database?.name);

      yield* stack.destroy();
    }),
  { tags: databaseTags, timeout: 300_000 },
);

test.provider(
  "ClusterRailway.Database deletes its Postgres and volume when removed, unless it or an outer policy retains it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return {
            projectId: project.projectId,
            environmentId: environment.environmentId,
            omitted: yield* urlOf(ClusterRailway.Database("OmittedDb", { project, environment })),
            retained: yield* urlOf(
              ClusterRailway.Database("RetainedDb", { project, environment, retain: true }),
            ),
            outerRetained: yield* urlOf(
              ClusterRailway.Database("OuterRetainedDb", { project, environment, retain: false }),
            ).pipe(RemovalPolicy.retain()),
          };
        }),
      );
      const { projectId, environmentId } = deployed;
      const before = yield* liveDatabases(projectId, environmentId);
      const omitted = serviceAt(before, deployed.omitted);
      const retained = serviceAt(before, deployed.retained);
      const outerRetained = serviceAt(before, deployed.outerRetained);
      expect(omitted?.volumes).toHaveLength(1);
      expect(retained?.volumes).toHaveLength(1);
      expect(outerRetained?.volumes).toHaveLength(1);

      yield* stack.deploy(suitePartition);
      const after = yield* liveDatabases(projectId, environmentId);
      expect(after).toContainEqual(retained);
      expect(after).toContainEqual(outerRetained);
      expect(after.map((service) => service.serviceId)).not.toContain(omitted?.serviceId);
      for (const { volumeInstanceId } of omitted?.volumes ?? []) {
        expect(yield* volumeGone(volumeInstanceId)).toBe("gone");
      }

      // Deleting the partition environment deletes the retained databases in it.
      yield* stack.destroy();
      for (const { volumeInstanceId } of [
        ...(retained?.volumes ?? []),
        ...(outerRetained?.volumes ?? []),
      ]) {
        expect(yield* volumeGone(volumeInstanceId)).toBe("gone");
      }
    }),
  { tags: databaseTags, timeout: 300_000 },
);

test.provider(
  "ClusterRailway.Database with retain: true and no project keeps the project it creates",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployOwn = (retain: boolean) =>
        stack
          .deploy(
            Effect.gen(function* () {
              const database = yield* Effect.service(Cluster.Database.Database).pipe(
                Effect.provide(ClusterRailway.Database("OwnProjectDb", { retain })),
              );
              return { url: database.url, network: database.network };
            }),
          )
          .pipe(
            Effect.flatMap(({ url, network }) => {
              const ids = railwayProject(network);
              return ids === undefined
                ? Effect.die(new Error("ClusterRailway.Database returned no Railway project"))
                : Effect.succeed({ url, ...ids });
            }),
          );

      yield* Effect.acquireUseRelease(
        // Deployed unretained first: if this deploy fails, destroy removes the project as usual.
        deployOwn(false),
        ({ projectId, environmentId }) =>
          Effect.gen(function* () {
            const { url } = yield* deployOwn(true);
            const database = serviceAt(yield* liveDatabases(projectId, environmentId), url);
            expect(database?.volumes).toHaveLength(1);

            yield* stack.deploy(Effect.void);
            expect(yield* readProjectDeletedAt(projectId).pipe(distilled)).toEqual({
              deletedAt: null,
            });
            expect(yield* liveDatabases(projectId, environmentId)).toContainEqual(database);
          }),
        ({ projectId }) =>
          Effect.gen(function* () {
            yield* deleteProject(projectId).pipe(
              Effect.catchTag("RailwayNotFound", () => Effect.void),
              distilled,
            );
            expect(yield* projectGone(projectId)).toBe("gone");
          }),
      );

      yield* stack.destroy();
    }),
  {
    tags: [...databaseTags, "provider:railway:project"],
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

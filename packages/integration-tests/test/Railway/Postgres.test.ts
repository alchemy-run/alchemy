import * as Drizzle from "@alchemy.run/drizzle/Postgres";
import * as Railway from "@alchemy.run/railway";
import { RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/railway/Credentials";
import { resolveConnectionOptions } from "@alchemy.run/sql/PostgresTls";
import { assert, describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { GraphQLLive, Railway as RailwayApi } from "@distilled.cloud/railway";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Alchemy from "alchemy";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { PostgresFn } from "./fixtures/async-postgres-fn.ts";
import PostgresApi, { Db, Site } from "./fixtures/postgres-api.ts";
import { railwayApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import {
  createForeignDatabase,
  expectSealedRow,
  forgetRow,
  readRow,
  writeLegacyRow,
} from "./redactedState.ts";
import { suitePartition } from "./suiteProject.ts";
import { volumeDeployments } from "./volumeDeployments.ts";
import { waitUntilVolumeGone } from "./waitUntilVolumeGone.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Compares hosts, so a failing assertion never prints the password.
const hostOf = (uri: Redacted.Redacted<string>) => new URL(Redacted.value(uri)).hostname;

const distilled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(Layer.merge(GraphQLLive, fromAuthProvider().pipe(Layer.provide(RailwayAuth)))),
  );

const firstOk = (rows: unknown): unknown => {
  if (!Array.isArray(rows) || rows[0] == null || typeof rows[0] !== "object") {
    return undefined;
  }
  return (rows[0] as { ok?: unknown }).ok;
};

const selectOne = Effect.fn(
  function* (_url: Redacted.Redacted<string>) {
    const sql = yield* PgClient.PgClient;
    return yield* sql`select 1 as ok`;
  },
  (effect, url) =>
    effect.pipe(
      Effect.provide(
        PgClient.layer({
          ...resolveConnectionOptions(url, { rejectUnauthorized: false }),
          // Bound each attempt so the retry schedule (not a hung socket) owns
          // the readiness budget.
          connectTimeout: "10 seconds",
        }),
      ),
      // Allow the new database and TCP proxy to become ready. Ten retries
      // bound backoff to 50 seconds; each connection attempt also has a timeout.
      Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 10 }),
    ),
);

const readVariables = Query.fn((projectId: string, environmentId: string, serviceId: string) =>
  RailwayApi.variables({ projectId, environmentId, serviceId, unrendered: true }),
);

const readServiceDeletedAt = Query.fn((id: string) => ({
  deletedAt: RailwayApi.service({ id }).deletedAt,
}));

const readService = Query.fn((id: string) => {
  const service = RailwayApi.service({ id });
  return {
    id: service.id,
    name: service.name,
    projectId: service.projectId,
    deletedAt: service.deletedAt,
  };
});

const readServiceInstance = Query.fn((environmentId: string, serviceId: string) => {
  const instance = RailwayApi.serviceInstance({ environmentId, serviceId });
  return {
    serviceId: instance.serviceId,
    image: instance.source.image,
    deploymentId: instance.latestDeployment.pipe(Query.map((deployment) => deployment.id)),
    deletedAt: instance.deletedAt,
  };
});

const readVolumeInstance = Query.fn((id: string) => {
  const volume = RailwayApi.volumeInstance({ id });
  return {
    id: volume.id,
    volumeId: volume.volumeId,
    name: volume.volume.name,
    mountPath: volume.mountPath,
    serviceId: volume.serviceId,
    deletedAt: volume.deletedAt,
  };
});

const readVolumeInstances = (environmentId: string, projectId: string) =>
  Query.items(
    RailwayApi.environment({ id: environmentId, projectId })
      .volumeInstances({ first: 10 })
      .pipe(Query.map((volume) => ({ id: volume.id, serviceId: volume.serviceId }))),
  ).pipe(Stream.runCollect);

const renameForeignVolume = Query.fn((volumeId: string, name: string) => ({
  id: RailwayApi.volumeUpdate({ volumeId, input: { name } }).id,
}));

const readEnvironmentConfig = Query.fn((id: string, projectId: string) => ({
  config: RailwayApi.environment({ id, projectId }).config,
}));

// The raw `source.autoUpdates` Railway stores, read without the provider's decoder.
type RawEnvironmentConfig = {
  services?: Record<string, { source?: { autoUpdates?: unknown } | null } | null>;
} | null;
const readRawAutoUpdates = (environmentId: string, projectId: string, serviceId: string) =>
  readEnvironmentConfig(environmentId, projectId).pipe(
    Effect.map(
      ({ config }) => (config as RawEnvironmentConfig)?.services?.[serviceId]?.source?.autoUpdates,
    ),
  );

const readTcpProxies = Query.fn((environmentId: string, serviceId: string) =>
  RailwayApi.tcpProxies({ environmentId, serviceId }).pipe(
    Query.map((proxy) => ({
      id: proxy.id,
      domain: proxy.domain,
      proxyPort: proxy.proxyPort,
      applicationPort: proxy.applicationPort,
      deletedAt: proxy.deletedAt,
      syncStatus: proxy.syncStatus,
    })),
  ),
);

const asVariableMap = (variables: unknown): Record<string, string> => {
  // distilled marks the variables map sensitive, so it arrives as Redacted.
  const value = reveal(variables);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      out[key] = item;
    }
  }
  return out;
};

const readServiceVariables = (projectId: string, environmentId: string, serviceId: string) =>
  readVariables(projectId, environmentId, serviceId).pipe(
    Effect.map(asVariableMap),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed({} as Record<string, string>)),
  );

const waitUntilServiceGone = (serviceId: string) =>
  readServiceDeletedAt(serviceId).pipe(
    Effect.map((service) => (service.deletedAt != null ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

class NotReady extends Data.TaggedError("NotReady")<{ status: number; body?: unknown }> {
  override get message() {
    return this.body === undefined
      ? `status ${this.status}`
      : `status ${this.status}: ${JSON.stringify(this.body)}`;
  }
}

// Deploy the database first, then extend the same stack with its clients.
// Each setup phase gets its own bounded budget; a remote image build no
// longer shares its deadline with database and volume provisioning.
const DatabaseFixtureStack = Alchemy.Stack(
  "RailwayPostgresFixture",
  { providers: Railway.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    return yield* Db;
  }),
);

const FixtureStack = Alchemy.Stack(
  "RailwayPostgresFixture",
  { providers: Railway.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const project = yield* Site;
    const db = yield* Db;
    const api = yield* PostgresApi;
    const fn = yield* PostgresFn;
    return {
      projectId: project.projectId,
      environmentId: db.environmentId,
      serviceId: api.serviceId,
      url: api.url,
      publicConnectionUri: db.publicConnectionUri,
      functionId: fn.serviceId,
      functionUrl: fn.url,
      mode: "effect" as const,
    };
  }),
);

test.provider(
  "create, select 1, update, list, and delete postgres",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.Postgres("Db", { project, environment });
        return { project, environment, db };
      });
      const created = yield* stack.deploy(program);
      yield* expectFound(
        Railway.Postgres.lookup({
          projectId: created.db.projectId,
          environmentId: created.db.environmentId,
          serviceId: created.db.serviceId,
        }),
        created.db,
      );

      // Railway deploys the service itself when it gets the volume. A second
      // deployment would stop the database while it initializes the disk.
      const deployments = yield* volumeDeployments(created.db);
      expect(deployments.map((deployment) => deployment.status)).toEqual(["SUCCESS"]);

      expect(created.db.serviceId).toEqual(expect.any(String));
      expect(created.db.serviceId.length).toBeGreaterThan(0);
      expect(created.db.projectId).toEqual(created.project.projectId);
      expect(created.db.environmentId).toEqual(created.environment.environmentId);
      expect(created.db.name).toEqual(expect.any(String));
      expect(created.db.name.length).toBeGreaterThan(0);
      expect(created.db.name.length).toBeLessThanOrEqual(32);
      expect(created.db.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(created.db.user).toEqual("postgres");
      expect(created.db.database).toEqual("railway");
      expect(created.db.volumeId.length).toBeGreaterThan(0);
      expect(created.db.volumeInstanceId.length).toBeGreaterThan(0);
      expect(created.db.tcpProxyId).toEqual(expect.any(String));
      expect(created.db.tcpProxyDomain).toEqual(expect.any(String));
      expect(created.db.tcpProxyDomain).toContain("proxy.rlwy.net");
      expect(created.db.tcpProxyPort).toEqual(expect.any(Number));
      expect(created.db.tcpProxyPort).toBeGreaterThan(0);
      expect(hostOf(created.db.connectionUri)).toEqual(`${created.db.name}.railway.internal`);
      assert(created.db.tcpProxyDomain !== undefined);
      expect(hostOf(created.db.publicConnectionUri)).toEqual(created.db.tcpProxyDomain);

      const { POSTGRES_PASSWORD: password } = yield* readServiceVariables(
        created.db.projectId,
        created.db.environmentId,
        created.db.serviceId,
      );
      assert(password !== undefined && password.length > 0);
      yield* expectSealedRow(stack, "Db", password);

      // A row written before the URIs were Redacted holds plain strings. The
      // next deploy re-observes the database and stores them Redacted.
      yield* writeLegacyRow(stack, "Db", password, ["connectionUri", "publicConnectionUri"]);
      const redeployed = yield* stack.deploy(program);
      expect(redeployed.db.serviceId).toEqual(created.db.serviceId);
      expect(redeployed.db.volumeId).toEqual(created.db.volumeId);
      yield* expectSealedRow(stack, "Db", password);
      const { attr: migrated } = yield* readRow(stack, "Db");
      expect(migrated.serviceId).toEqual(created.db.serviceId);
      expect(migrated.volumeId).toEqual(created.db.volumeId);
      expect((yield* stack.plan(program)).resources.Db?.action).toEqual("noop");

      // One plain URI is enough to plan the upgrade.
      yield* writeLegacyRow(stack, "Db", password, ["connectionUri"]);
      expect((yield* stack.plan(program)).resources.Db?.action).toEqual("update");

      const fetched = yield* readService(created.db.serviceId);
      expect(fetched.id).toEqual(created.db.serviceId);
      expect(fetched.name).toEqual(created.db.name);
      expect(fetched.projectId).toEqual(created.db.projectId);
      expect(fetched.deletedAt).toBeNull();

      const instance = yield* readServiceInstance(created.db.environmentId, created.db.serviceId);
      expect(instance.serviceId).toEqual(created.db.serviceId);
      expect(instance.image).toEqual(expect.stringContaining("postgres-ssl"));

      const volume = yield* readVolumeInstance(created.db.volumeInstanceId);
      expect(volume.id).toEqual(created.db.volumeInstanceId);
      expect(volume.volumeId).toEqual(created.db.volumeId);
      expect(volume.mountPath).toEqual("/var/lib/postgresql/data");
      expect(volume.serviceId).toEqual(created.db.serviceId);

      const proxies = yield* readTcpProxies(created.db.environmentId, created.db.serviceId);
      const liveProxy = proxies.find(
        (proxy) => proxy.deletedAt == null && proxy.syncStatus !== "DELETED",
      );
      expect(liveProxy).toBeDefined();
      expect(liveProxy?.id).toEqual(created.db.tcpProxyId);
      expect(liveProxy?.applicationPort).toEqual(5432);

      const provider = yield* Provider.findProvider(Railway.Postgres);
      const listed = yield* provider.list();
      const found = listed.find((row) => row.serviceId === created.db.serviceId);
      expect(found).toBeDefined();
      expect(found?.name).toEqual(created.db.name);
      expect(found?.projectId).toEqual(created.db.projectId);

      const rows = yield* selectOne(created.db.publicConnectionUri);
      expect(firstOk(rows)).toEqual(1);

      const nextName = created.db.name.slice(0, -1) + (created.db.name.endsWith("z") ? "y" : "z");

      const renamed = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.Postgres("Db", { project, environment, name: nextName });
        return { project, environment, db };
      });
      const updated = yield* stack.deploy(renamed);
      yield* expectSealedRow(stack, "Db", password);

      expect(updated.db.serviceId).toEqual(created.db.serviceId);
      expect(updated.db.name).toEqual(nextName);
      expect(updated.db.projectId).toEqual(created.db.projectId);
      expect(updated.db.volumeId).toEqual(created.db.volumeId);
      expect(hostOf(updated.db.connectionUri)).toEqual(`${nextName}.railway.internal`);

      const fetchedUpdate = yield* readService(updated.db.serviceId);
      expect(fetchedUpdate.id).toEqual(updated.db.serviceId);
      expect(fetchedUpdate.name).toEqual(nextName);

      // Without its row, the next deploy adopts the database by name.
      yield* forgetRow(stack, "Db");
      const adopted = yield* stack.deploy(renamed);
      expect(adopted.db.serviceId).toEqual(created.db.serviceId);
      expect(adopted.db.volumeId).toEqual(created.db.volumeId);
      yield* expectSealedRow(stack, "Db", password);
      expect((yield* stack.plan(renamed)).resources.Db?.action).toEqual("noop");

      yield* stack.destroy();

      const gone = yield* waitUntilServiceGone(created.db.serviceId);
      expect(gone).toEqual("gone");
      const volumeGone = yield* waitUntilVolumeGone(created.db.volumeInstanceId);
      expect(volumeGone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 300_000,
  },
);

test.provider(
  "a deploy after an interrupted one lets postgres finish its first deployment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* stack.deploy(suitePartition);
      const { environmentId, projectId } = environment;
      expect(yield* readVolumeInstances(environmentId, projectId)).toEqual([]);

      const program = (image: string) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Postgres("Db", { project, environment, image });
        });

      // Stop the first deploy once Railway is deploying the service on its new volume.
      const interrupted = yield* Effect.forkChild(
        stack.deploy(program("ghcr.io/railwayapp-templates/postgres-ssl:16.15")),
      );
      const volume = yield* readVolumeInstances(environmentId, projectId).pipe(
        Effect.map((volumes) => volumes.find(({ serviceId }) => serviceId !== null)),
        Effect.repeat({
          until: (found) => found !== undefined,
          schedule: Schedule.spaced("1 second"),
          times: 60,
        }),
      );
      assert(volume?.serviceId != null);
      const deployments = volumeDeployments({
        projectId,
        environmentId,
        serviceId: volume.serviceId,
        volumeInstanceId: volume.id,
      });
      const [first] = yield* deployments.pipe(
        Effect.repeat({
          until: (found) => found.length > 0,
          schedule: Schedule.spaced("1 second"),
          times: 60,
        }),
      );
      yield* Fiber.interrupt(interrupted);
      assert(first !== undefined);
      expect(first.status).not.toEqual("SUCCESS");

      // The new image needs a deployment of its own, which must wait for the first.
      const firstStatuses = new Set<string>();
      const watching = yield* deployments.pipe(
        Effect.map((found) => {
          const status = found.find(({ id }) => id === first.id)?.status;
          if (status !== undefined) firstStatuses.add(status);
        }),
        Effect.repeat(Schedule.spaced("1 second")),
        Effect.forkChild,
      );
      const db = yield* stack.deploy(program("ghcr.io/railwayapp-templates/postgres-ssl:16.16"));
      yield* Fiber.interrupt(watching);
      expect(db.serviceId).toEqual(volume.serviceId);
      expect(db.volumeInstanceId).toEqual(volume.id);
      expect([...firstStatuses]).toContain("SUCCESS");
      expect((yield* deployments).map(({ status }) => status)).toEqual(["SUCCESS", "REMOVED"]);
      expect(firstOk(yield* selectOne(db.publicConnectionUri))).toEqual(1);

      yield* stack.destroy();
      expect(yield* waitUntilServiceGone(db.serviceId)).toEqual("gone");
      expect(yield* waitUntilVolumeGone(db.volumeInstanceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 300_000,
  },
);

test.provider(
  "a postgres pinned to a region is not replaced on redeploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const region = "europe-west4-drams3a";
      const program = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.Postgres("Db", { project, environment, region });
        return { db };
      });
      const created = yield* stack.deploy(program);
      expect(created.db.region).toEqual(region);

      expect((yield* stack.plan(program)).resources.Db?.action).toEqual("noop");
      const redeployed = yield* stack.deploy(program);
      expect(redeployed.db.serviceId).toEqual(created.db.serviceId);
      expect(redeployed.db.volumeId).toEqual(created.db.volumeId);
      expect(redeployed.db.region).toEqual(region);

      yield* stack.destroy();
      expect(yield* waitUntilServiceGone(created.db.serviceId)).toEqual("gone");
      expect(yield* waitUntilVolumeGone(created.db.volumeInstanceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 300_000,
  },
);

test.provider(
  "a postgres another environment created gets its instance in this one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Railway doesn't fan an existing service out to other environments:
      // the second Postgres attaches to the first's service, which has no
      // instance in its environment until reconcile adds one.
      const both = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const staging = yield* Railway.Environment("Staging", { project });
        const prod = yield* Railway.Postgres("DbProd", { project, environment, public: false });
        const stage = yield* Railway.Postgres("DbStaging", {
          project,
          environment: staging,
          name: prod.name,
          public: false,
        });
        return { prod, stage };
      });
      const created = yield* stack.deploy(both);
      expect(created.stage.serviceId).toEqual(created.prod.serviceId);

      // Without public networking the public URI is empty, still Redacted.
      for (const [fqn, db] of [
        ["DbProd", created.prod],
        ["DbStaging", created.stage],
      ] satisfies ReadonlyArray<[string, typeof created.prod]>) {
        expect(Redacted.value(db.publicConnectionUri).length).toEqual(0);
        const { POSTGRES_PASSWORD: password } = yield* readServiceVariables(
          db.projectId,
          db.environmentId,
          db.serviceId,
        );
        assert(password !== undefined && password.length > 0);
        yield* expectSealedRow(stack, fqn, password);
      }
      const plan = yield* stack.plan(both);
      expect(plan.resources.DbProd?.action).toEqual("noop");
      expect(plan.resources.DbStaging?.action).toEqual("noop");
      expect(created.stage.environmentId).not.toEqual(created.prod.environmentId);

      const instance = yield* readServiceInstance(
        created.stage.environmentId,
        created.stage.serviceId,
      );
      expect(instance.serviceId).toEqual(created.stage.serviceId);
      expect(instance.image).toEqual(expect.stringContaining("postgres-ssl"));

      const volume = yield* readVolumeInstance(created.stage.volumeInstanceId);
      expect(volume.serviceId).toEqual(created.stage.serviceId);
      expect(volume.mountPath).toEqual("/var/lib/postgresql/data");

      // Dropping the staging Postgres must only delete its instance.
      yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          yield* Railway.Environment("Staging", { project });
          return yield* Railway.Postgres("DbProd", { project, environment, public: false });
        }),
      );
      const prodInstance = yield* readServiceInstance(
        created.prod.environmentId,
        created.prod.serviceId,
      );
      expect(prodInstance.serviceId).toEqual(created.prod.serviceId);
      expect(prodInstance.deletedAt).toBeNull();
      const prodVolume = yield* readVolumeInstance(created.prod.volumeInstanceId);
      expect(prodVolume.serviceId).toEqual(created.prod.serviceId);
      expect(prodVolume.deletedAt).toBeNull();

      yield* stack.destroy();
      expect(yield* waitUntilServiceGone(created.prod.serviceId)).toEqual("gone");
      expect(yield* waitUntilVolumeGone(created.prod.volumeInstanceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 300_000,
  },
);

test.provider(
  "adopts a postgres created outside the stack only when told to",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* stack.deploy(suitePartition);
      const foreign = yield* createForeignDatabase({
        projectId: environment.projectId,
        environmentId: environment.environmentId,
        image: Railway.DEFAULT_POSTGRES_IMAGE,
        mountPath: Railway.POSTGRES_MOUNT_PATH,
        variables: { POSTGRES_PASSWORD: crypto.randomUUID().replaceAll("-", "") },
      });
      const { name } = foreign;
      const { POSTGRES_PASSWORD: password } = yield* readServiceVariables(
        environment.projectId,
        environment.environmentId,
        foreign.serviceId,
      );
      assert(password !== undefined && password.length > 0);

      const program = (allowAdoption: boolean) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Postgres("Foreign", { project, environment, name }).pipe(
            adopt(allowAdoption),
          );
        });
      const denied = yield* Effect.result(stack.deploy(program(false)));
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) {
        expect(denied.failure).toBeInstanceOf(OwnedBySomeoneElse);
      }

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.serviceId).toEqual(foreign.serviceId);
      expect(adopted.volumeId).toEqual(foreign.volumeId);
      expect(hostOf(adopted.connectionUri)).toEqual(`${name}.railway.internal`);
      const { POSTGRES_PASSWORD: kept } = yield* readServiceVariables(
        adopted.projectId,
        adopted.environmentId,
        adopted.serviceId,
      );
      expect(kept === password).toBe(true);
      yield* expectSealedRow(stack, "Foreign", password);
      expect((yield* stack.plan(program(true))).resources.Foreign?.action).toEqual("noop");

      yield* stack.destroy();
      expect(yield* waitUntilServiceGone(foreign.serviceId)).toEqual("gone");
      expect(yield* waitUntilVolumeGone(adopted.volumeInstanceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 300_000,
  },
);

test.provider(
  "adopting postgres keeps its image and volume name; imageUpdates applies without a redeploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* stack.deploy(suitePartition);
      const image18 = "ghcr.io/railwayapp-templates/postgres-ssl:18";
      const foreign = yield* createForeignDatabase({
        projectId: environment.projectId,
        environmentId: environment.environmentId,
        image: image18,
        mountPath: Railway.POSTGRES_MOUNT_PATH,
        variables: { POSTGRES_PASSWORD: crypto.randomUUID().replaceAll("-", "") },
      });
      const customVolumeName = `pg-existing-${environment.environmentId.slice(0, 8)}`;
      yield* renameForeignVolume(foreign.volumeId, customVolumeName);

      const program = (imageUpdates?: Railway.ImageUpdates) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Postgres("Foreign18", {
            project,
            environment,
            name: foreign.name,
            public: false,
            ...(imageUpdates !== undefined ? { imageUpdates } : {}),
          }).pipe(adopt(true));
        });

      // Adopt with neither `image` nor `imageUpdates` (#2742): the database
      // keeps postgres-ssl:18 and its volume keeps its own name.
      const bare = program();
      const adopted = yield* stack.deploy(bare);
      expect(adopted.serviceId).toEqual(foreign.serviceId);
      expect(adopted.volumeId).toEqual(foreign.volumeId);
      expect(adopted.image).toEqual(image18);
      const adoptedInstance = yield* readServiceInstance(adopted.environmentId, adopted.serviceId);
      expect(adoptedInstance.image).toEqual(image18);
      expect((yield* readVolumeInstance(adopted.volumeInstanceId)).name).toEqual(customVolumeName);
      expect((yield* stack.plan(bare)).resources.Foreign18?.action).toEqual("noop");

      // Then set a policy: it lands in `source.autoUpdates` without touching
      // the image, the volume name, or the running deployment.
      const policy = {
        type: "patch",
        tagMode: "semver",
        schedule: [{ day: 6, startHour: 2, endHour: 6 }],
      } as const;
      const withPolicy = program(policy);
      const updated = yield* stack.deploy(withPolicy);
      expect(updated.serviceId).toEqual(foreign.serviceId);
      expect(updated.imageUpdates).toEqual(policy);
      expect(
        yield* readRawAutoUpdates(updated.environmentId, updated.projectId, updated.serviceId),
      ).toMatchObject(policy);
      const updatedInstance = yield* readServiceInstance(updated.environmentId, updated.serviceId);
      expect(updatedInstance.image).toEqual(image18);
      expect(updatedInstance.deploymentId).toEqual(adoptedInstance.deploymentId);
      expect((yield* readVolumeInstance(updated.volumeInstanceId)).name).toEqual(customVolumeName);
      expect((yield* stack.plan(withPolicy)).resources.Foreign18?.action).toEqual("noop");

      yield* stack.destroy();
      expect(yield* waitUntilServiceGone(foreign.serviceId)).toEqual("gone");
      expect(yield* waitUntilVolumeGone(adopted.volumeInstanceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 300_000,
  },
);

// Runtime fixture failures must not prevent the independent resource lifecycle test.
describe(
  "ConnectPostgres runtime integrations",
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "provider:railway:variable",
      "live",
    ],
  },
  () => {
    const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
      limit: railwayApi,
      providers: Railway.providers(),
    });

    beforeAll(deploy(DatabaseFixtureStack), { timeout: 120_000 });
    const fixture = beforeAll(deploy(FixtureStack), { timeout: 120_000 });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(FixtureStack), { timeout: 120_000 });

    test(
      "a Service connects and SELECTs through ConnectPostgres",
      Effect.gen(function* () {
        const out = yield* fixture;
        expect(out.serviceId).toEqual(expect.any(String));
        expect(out.serviceId.length).toBeGreaterThan(0);
        expect(out.url).toEqual(expect.any(String));
        expect(out.url).toContain("up.railway.app");

        const fetched = yield* distilled(readService(out.serviceId));
        expect(fetched.id).toEqual(out.serviceId);
        expect(fetched.deletedAt).toBeNull();

        const vars = yield* distilled(
          readServiceVariables(out.projectId, out.environmentId, out.serviceId),
        );
        expect((vars[Railway.DATABASE_URL_SECRET] ?? "").length).toBeGreaterThan(0);

        const client = yield* HttpClient.HttpClient;
        const get = (path: string) =>
          client.get(`${out.url}${path}`).pipe(
            Effect.timeoutOrElse({
              duration: "8 seconds",
              orElse: () => Effect.fail(new NotReady({ status: 0 })),
            }),
            Effect.flatMap((res) =>
              res.status === 200
                ? res.json.pipe(Effect.mapError(() => new NotReady({ status: res.status })))
                : Effect.fail(new NotReady({ status: res.status })),
            ),
            Effect.retry({
              while: (e) =>
                e._tag === "NotReady" &&
                (e.status === 0 || e.status === 404 || e.status === 502 || e.status === 503),
              schedule: Schedule.exponential("500 millis").pipe(
                Schedule.upTo({ duration: "45 seconds" }),
              ),
              times: 10,
            }),
          );

        const getText = client.get(out.url!).pipe(
          Effect.timeoutOrElse({
            duration: "8 seconds",
            orElse: () => Effect.fail(new NotReady({ status: 0 })),
          }),
          Effect.flatMap((res) =>
            res.status === 200
              ? res.text.pipe(Effect.mapError(() => new NotReady({ status: res.status })))
              : Effect.fail(new NotReady({ status: res.status })),
          ),
          Effect.retry({
            while: (e) =>
              e._tag === "NotReady" &&
              (e.status === 0 || e.status === 404 || e.status === 502 || e.status === 503),
            schedule: Schedule.exponential("500 millis").pipe(
              Schedule.upTo({ duration: "45 seconds" }),
            ),
            times: 10,
          }),
        );

        if (out.mode === "effect") {
          const ping = (yield* get("/ping")) as { ok?: boolean };
          expect(ping.ok).toEqual(true);

          const health = (yield* get("/health")) as { rows?: unknown };
          expect(firstOk(health.rows)).toEqual(1);
        } else {
          // Public image fallback: docker push is impossible without a
          // registry. HTTP health is hashicorp/http-echo; SELECT 1 runs
          // over the public TCP proxy. ConnectPostgres still packed
          // DATABASE_URL onto the Service.
          const body = yield* getText;
          expect(typeof body).toEqual("string");
          expect(body.length).toBeGreaterThan(0);
        }

        const rows = yield* selectOne(out.publicConnectionUri);
        expect(firstOk(rows)).toEqual(1);
      }).pipe(logLevel),
      { timeout: 120_000 },
    );

    test(
      "an async Function SELECTs through env.DATABASE_URL",
      Effect.gen(function* () {
        const out = yield* fixture;
        expect(out.functionId).toEqual(expect.any(String));
        expect(out.functionUrl).toEqual(expect.any(String));
        expect(out.functionUrl).toContain("up.railway.app");

        const vars = yield* distilled(
          readServiceVariables(out.projectId, out.environmentId, out.functionId),
        );
        expect((vars[Railway.DATABASE_URL_SECRET] ?? "").length).toBeGreaterThan(0);

        const client = yield* HttpClient.HttpClient;
        const get = (path: string) =>
          client.get(`${out.functionUrl}${path}`).pipe(
            Effect.timeoutOrElse({
              duration: "8 seconds",
              orElse: () => Effect.fail(new NotReady({ status: 0 })),
            }),
            Effect.flatMap((res) =>
              res.status === 200
                ? res.json.pipe(Effect.mapError(() => new NotReady({ status: res.status })))
                : res.text.pipe(
                    Effect.catch(() => Effect.succeed("")),
                    Effect.flatMap((body) =>
                      Effect.fail(new NotReady({ status: res.status, body })),
                    ),
                  ),
            ),
            Effect.retry({
              while: (e) =>
                e._tag === "NotReady" &&
                (e.status === 0 || e.status === 404 || e.status === 502 || e.status === 503),
              schedule: Schedule.exponential("500 millis").pipe(
                Schedule.upTo({ duration: "45 seconds" }),
              ),
              times: 10,
            }),
          );

        const health = (yield* get("/")) as { rows?: unknown };
        expect(firstOk(health.rows)).toEqual(1);
      }).pipe(logLevel),
      { timeout: 120_000 },
    );
  },
);

import * as Railway from "@alchemy.run/railway";
import { RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/railway/Credentials";
import { assert, describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { GraphQLLive, Railway as RailwayApi } from "@distilled.cloud/railway";
import * as MysqlClient from "@effect/sql-mysql2/MysqlClient";
import * as Alchemy from "alchemy";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import MySQLApi, { Db, Site } from "./fixtures/mysql-api.ts";
import { railwayApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import {
  createForeignDatabase,
  expectSealedRow,
  forgetRow,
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
    const sql = yield* MysqlClient.MysqlClient;
    return yield* sql`select 1 as ok`;
  },
  (effect, url) =>
    effect.pipe(
      Effect.provide(
        MysqlClient.layer({
          url,
          maxConnections: 1,
          poolConfig: { connectTimeout: 5_000 },
        }),
      ),
      Effect.timeout("10 seconds"),
      // A freshly provisioned Railway MySQL can close connections for a while
      // after it reports ready ("Connection lost: The server closed the
      // connection"). Eleven attempts, 3s apart: at most ~30s of backoff, and
      // each attempt is bounded by the 10s timeout.
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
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
    startCommand: instance.startCommand,
  };
});

const readVolumeInstance = Query.fn((id: string) => {
  const volume = RailwayApi.volumeInstance({ id });
  return {
    id: volume.id,
    volumeId: volume.volumeId,
    mountPath: volume.mountPath,
    serviceId: volume.serviceId,
  };
});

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

const FixtureStack = Alchemy.Stack(
  "RailwayMySQLFixture",
  { providers: Railway.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const project = yield* Site;
    const db = yield* Db;
    const api = yield* MySQLApi;
    return {
      projectId: project.projectId,
      environmentId: db.environmentId,
      serviceId: api.serviceId,
      url: api.url,
      publicConnectionUri: db.publicConnectionUri,
      mode: "effect" as const,
    };
  }),
);

test.provider(
  "create, select 1, update, list, and delete mysql",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.MySQL("Db", { project, environment });
        return { project, environment, db };
      });
      const created = yield* stack.deploy(program);
      yield* expectFound(
        Railway.MySQL.lookup({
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
      expect(created.db.user).toEqual("root");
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

      const fetched = yield* readService(created.db.serviceId);
      expect(fetched.id).toEqual(created.db.serviceId);
      expect(fetched.name).toEqual(created.db.name);
      expect(fetched.projectId).toEqual(created.db.projectId);
      expect(fetched.deletedAt).toBeNull();

      const instance = yield* readServiceInstance(created.db.environmentId, created.db.serviceId);
      expect(instance.serviceId).toEqual(created.db.serviceId);
      expect(instance.image).toEqual(expect.stringContaining("mysql"));
      expect(instance.startCommand).toEqual(Railway.DEFAULT_MYSQL_START_COMMAND);

      const volume = yield* readVolumeInstance(created.db.volumeInstanceId);
      expect(volume.id).toEqual(created.db.volumeInstanceId);
      expect(volume.volumeId).toEqual(created.db.volumeId);
      expect(volume.mountPath).toEqual("/var/lib/mysql");
      expect(volume.serviceId).toEqual(created.db.serviceId);

      const proxies = yield* readTcpProxies(created.db.environmentId, created.db.serviceId);
      const liveProxy = proxies.find(
        (proxy) => proxy.deletedAt == null && proxy.syncStatus !== "DELETED",
      );
      expect(liveProxy).toBeDefined();
      expect(liveProxy?.id).toEqual(created.db.tcpProxyId);
      expect(liveProxy?.applicationPort).toEqual(3306);

      const vars = yield* readServiceVariables(
        created.db.projectId,
        created.db.environmentId,
        created.db.serviceId,
      );
      expect(vars.MYSQLHOST).toEqual("${{RAILWAY_PRIVATE_DOMAIN}}");
      expect(vars.MYSQLPORT).toEqual("3306");
      expect(vars.MYSQLUSER).toEqual("root");
      expect((vars.MYSQLPASSWORD ?? "").length).toBeGreaterThan(0);
      expect(vars.MYSQLDATABASE).toEqual("railway");
      expect((vars[Railway.MYSQL_URL_SECRET] ?? "").length).toBeGreaterThan(0);
      expect((vars[Railway.MYSQL_PUBLIC_URL_SECRET] ?? "").length).toBeGreaterThan(0);

      const password = vars.MYSQLPASSWORD;
      assert(password !== undefined && password.length > 0);
      yield* expectSealedRow(stack, "Db", password);
      // A row written before the URIs were Redacted holds plain strings.
      yield* writeLegacyRow(stack, "Db", password, ["connectionUri", "publicConnectionUri"]);
      expect((yield* stack.plan(program)).resources.Db?.action).toEqual("update");

      const provider = yield* Provider.findProvider(Railway.MySQL);
      yield* Effect.logDebug("MySQL test: provider.list started");
      const listed = yield* provider.list();
      yield* Effect.logDebug("MySQL test: provider.list completed");
      const found = listed.find((row) => row.serviceId === created.db.serviceId);
      expect(found).toBeDefined();
      expect(found?.name).toEqual(created.db.name);
      expect(found?.projectId).toEqual(created.db.projectId);

      yield* Effect.logDebug("MySQL test: SELECT 1 started");
      const rows = yield* selectOne(created.db.publicConnectionUri);
      yield* Effect.logDebug("MySQL test: SELECT 1 completed");
      expect(firstOk(rows)).toEqual(1);

      const nextName = created.db.name.slice(0, -1) + (created.db.name.endsWith("z") ? "y" : "z");

      yield* Effect.logDebug("MySQL test: update started");
      const renamed = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.MySQL("Db", { project, environment, name: nextName });
        return { project, environment, db };
      });
      const updated = yield* stack.deploy(renamed);
      yield* expectSealedRow(stack, "Db", password);
      expect((yield* stack.plan(renamed)).resources.Db?.action).toEqual("noop");

      yield* Effect.logDebug("MySQL test: update completed");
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

      // Without public networking the public URI is empty, still Redacted.
      const internal = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.MySQL("Db", {
          project,
          environment,
          name: nextName,
          public: false,
        });
        return { project, environment, db };
      });
      const closed = yield* stack.deploy(internal);
      expect(closed.db.serviceId).toEqual(created.db.serviceId);
      expect(Redacted.value(closed.db.publicConnectionUri).length).toEqual(0);
      yield* expectSealedRow(stack, "Db", password);
      expect((yield* stack.plan(internal)).resources.Db?.action).toEqual("noop");

      yield* stack.destroy();

      const gone = yield* waitUntilServiceGone(created.db.serviceId);
      expect(gone).toEqual("gone");
      const volumeGone = yield* waitUntilVolumeGone(created.db.volumeInstanceId);
      expect(volumeGone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:mysql",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "provider:railway:variable",
      "live",
    ],
    timeout: 300_000,
  },
);

test.provider(
  "adopts a mysql created outside the stack only when told to",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* stack.deploy(suitePartition);
      const foreign = yield* createForeignDatabase({
        projectId: environment.projectId,
        environmentId: environment.environmentId,
        image: Railway.DEFAULT_MYSQL_IMAGE,
        mountPath: Railway.MYSQL_MOUNT_PATH,
        variables: { MYSQL_ROOT_PASSWORD: crypto.randomUUID().replaceAll("-", "") },
      });
      const { name } = foreign;
      const { MYSQL_ROOT_PASSWORD: password } = yield* readServiceVariables(
        environment.projectId,
        environment.environmentId,
        foreign.serviceId,
      );
      assert(password !== undefined && password.length > 0);

      const program = (allowAdoption: boolean) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.MySQL("Foreign", { project, environment, name }).pipe(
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
      const { MYSQL_ROOT_PASSWORD: kept } = yield* readServiceVariables(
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
      "provider:railway:mysql",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 300_000,
  },
);

// Runtime fixture failures must not prevent the independent resource lifecycle test.
describe(
  "ConnectMySQL runtime integrations",
  {
    tags: [
      "provider:railway",
      "provider:railway:mysql",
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

    // Database (30–60s) then a Service build (60–150s) — same budget as Mongo.
    const fixture = beforeAll(deploy(FixtureStack), { timeout: 240_000 });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(FixtureStack), { timeout: 120_000 });

    test(
      "a Service connects and SELECTs through ConnectMySQL",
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
        expect((vars[Railway.MYSQL_URL_SECRET] ?? "").length).toBeGreaterThan(0);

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
          const body = yield* getText;
          expect(typeof body).toEqual("string");
          expect(body.length).toBeGreaterThan(0);
        }

        const rows = yield* selectOne(out.publicConnectionUri);
        expect(firstOk(rows)).toEqual(1);
      }).pipe(logLevel),
      { timeout: 120_000 },
    );
  },
);

import * as Railway from "@alchemy.run/railway";
import { RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/railway/Credentials";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { defaultStage } from "@alchemy.run/test/Core";
import { Query } from "@distilled.cloud/core/query";
import { GraphQLLive, Railway as RailwayApi } from "@distilled.cloud/railway";
import * as Alchemy from "alchemy";
import { reveal } from "alchemy/Util/Redaction";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { railwayApi } from "./limit.ts";

const { test, deploy, destroy } = Test.make({
  limit: railwayApi,
  providers: Railway.providers(),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const distilled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(Layer.merge(GraphQLLive, fromAuthProvider().pipe(Layer.provide(RailwayAuth)))),
  );

// The base stage and its fork, per user and worktree.
const BASE = defaultStage();
const FORK = `${BASE}-fork`;
// Forks a stage nothing deployed.
const ORPHAN = `${BASE}-orphan`;

/**
 * Every stage but BASE forks BASE, or `forkOf`. The program is the same at
 * every stage; only the message the Api serves and, in one step, its name
 * differ.
 */
const makeStack = (options: { apiName?: string; forkOf?: string } = {}) =>
  Alchemy.Stack(
    "RailwayForkFixture",
    { providers: Railway.providers(), state: Alchemy.localState() },
    Effect.gen(function* () {
      const stage = yield* Alchemy.Stage;
      const app = yield* Railway.Project("App", {
        fork: stage === BASE ? undefined : { stage: options.forkOf ?? BASE },
      });
      const db = yield* Railway.Postgres("Db", { project: app, public: false });
      const api = yield* Railway.Service("Api", {
        project: app,
        image: "nginx:alpine",
        publicDomain: false,
        env: { MESSAGE: stage === BASE ? "base" : "fork" },
        ...(options.apiName !== undefined ? { name: options.apiName } : {}),
      });
      const data = yield* Railway.Volume("Data", {
        project: app,
        service: api,
        mountPath: "/data",
      });
      const job = yield* Railway.Function("Job", {
        project: app,
        source: `console.log("tick");`,
        http: false,
      });
      return {
        projectId: app.projectId,
        environmentId: app.environmentId,
        fork: app.fork,
        apiServiceId: api.serviceId,
        apiName: api.name,
        dbServiceId: db.serviceId,
        dbVolumeId: db.volumeId,
        volumeId: data.volumeId,
        jobServiceId: job.serviceId,
      };
    }),
  );

const Stack = makeStack();

const readMessage = Query.fn((projectId: string, environmentId: string, serviceId: string) =>
  RailwayApi.variables({ projectId, environmentId, serviceId, unrendered: true }),
);

const messageIn = (projectId: string, environmentId: string, serviceId: string) =>
  distilled(readMessage(projectId, environmentId, serviceId)).pipe(
    Effect.map((variables) => (reveal(variables) as Record<string, string>).MESSAGE),
  );

const readEnvironment = Query.fn((id: string) => {
  const env = RailwayApi.environment({ id });
  return {
    deletedAt: env.deletedAt,
    services: env
      .serviceInstances({ first: 50 })
      .pipe(
        Query.map((instance) => ({ serviceId: instance.serviceId, deletedAt: instance.deletedAt })),
      ),
    volumes: env
      .volumeInstances({ first: 50 })
      .pipe(
        Query.map((instance) => ({ volumeId: instance.volumeId, deletedAt: instance.deletedAt })),
      ),
  };
});

/** The live service and volume ids of an environment, or `undefined` once it's gone. */
const observe = (environmentId: string) =>
  distilled(readEnvironment(environmentId)).pipe(
    Effect.map((env) =>
      env.deletedAt != null
        ? undefined
        : {
            services: (env.services ?? [])
              .filter((instance) => instance.deletedAt == null)
              .map((instance) => instance.serviceId),
            volumes: (env.volumes ?? [])
              .filter((instance) => instance.deletedAt == null)
              .map((instance) => instance.volumeId),
          },
    ),
    Effect.catchTag(["RailwayNotFound", "RailwayForbidden"], () => Effect.undefined),
  );

const readProject = Query.fn((id: string) => ({ deletedAt: RailwayApi.project({ id }).deletedAt }));

const projectGone = (projectId: string) =>
  distilled(readProject(projectId)).pipe(
    Effect.map((project) => project.deletedAt != null),
    Effect.catchTag(["RailwayNotFound", "RailwayForbidden"], () => Effect.succeed(true)),
  );

test(
  "a stage forks another: resources bind to their copies, and destroying the fork leaves the source",
  Effect.gen(function* () {
    const Orphan = makeStack({ forkOf: `${BASE}-undeployed` });
    yield* destroy(Orphan, { stage: ORPHAN });
    yield* destroy(Stack, { stage: FORK });
    yield* destroy(Stack, { stage: BASE });

    const base = yield* deploy(Stack, { stage: BASE });
    expect(base.fork).toBeUndefined();

    // Forking an undeployed stage fails with a typed error, before creating anything.
    const orphan = yield* deploy(Orphan, { stage: ORPHAN }).pipe(Effect.exit);
    expect(Exit.isFailure(orphan)).toBe(true);
    expect(Exit.isFailure(orphan) ? Cause.pretty(orphan.cause) : "").toContain(
      "Railway.ProjectForkSourceNotFound",
    );
    yield* destroy(Orphan, { stage: ORPHAN });

    const fork = yield* deploy(Stack, { stage: FORK });

    // The fork lives in the base stage's project, in an environment of its own.
    expect(fork.projectId).toEqual(base.projectId);
    expect(fork.environmentId).not.toEqual(base.environmentId);
    expect(fork.fork).toEqual({ stage: BASE, sourceEnvironmentId: base.environmentId });

    // Every resource bound to the copy Railway carried into the fork.
    expect(fork.apiServiceId).toEqual(base.apiServiceId);
    expect(fork.apiName).toEqual(base.apiName);
    expect(fork.dbServiceId).toEqual(base.dbServiceId);
    expect(fork.dbVolumeId).toEqual(base.dbVolumeId);
    expect(fork.volumeId).toEqual(base.volumeId);
    expect(fork.jobServiceId).toEqual(base.jobServiceId);

    const forked = yield* observe(fork.environmentId);
    expect(forked?.services).toEqual(
      expect.arrayContaining([base.apiServiceId, base.dbServiceId, base.jobServiceId]),
    );
    expect(forked?.services).toHaveLength(3);
    expect(forked?.volumes).toEqual(expect.arrayContaining([base.volumeId, base.dbVolumeId]));

    // The fork's change lands in the fork only.
    expect(yield* messageIn(fork.projectId, fork.environmentId, fork.apiServiceId)).toEqual("fork");
    expect(yield* messageIn(base.projectId, base.environmentId, base.apiServiceId)).toEqual("base");

    // A redeploy is a no-op: the fork keeps binding to the same copies.
    const again = yield* deploy(Stack, { stage: FORK });
    expect(again).toEqual(fork);

    // Railway names a service once for every environment, so a fork refuses
    // to rename what it shares with its source.
    const renamed = yield* deploy(makeStack({ apiName: "fork-renamed" }), { stage: FORK }).pipe(
      Effect.exit,
    );
    expect(Exit.isFailure(renamed)).toBe(true);
    expect(Exit.isFailure(renamed) ? Cause.pretty(renamed.cause) : "").toContain(
      "Railway.ForkRenameRefused",
    );

    yield* destroy(Stack, { stage: FORK });

    // The forked environment is gone; the base stage is whole.
    const forkGone = yield* observe(fork.environmentId).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (env) => env === undefined,
        times: 15,
      }),
    );
    expect(forkGone).toBeUndefined();
    const source = yield* observe(base.environmentId);
    expect(source?.services).toEqual(
      expect.arrayContaining([base.apiServiceId, base.dbServiceId, base.jobServiceId]),
    );
    expect(source?.volumes).toEqual(expect.arrayContaining([base.volumeId, base.dbVolumeId]));
    expect(yield* messageIn(base.projectId, base.environmentId, base.apiServiceId)).toEqual("base");

    yield* destroy(Stack, { stage: BASE });
    expect(
      yield* projectGone(base.projectId).pipe(
        Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (gone) => gone, times: 15 }),
      ),
    ).toBe(true);
  }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:project", "live"],
    timeout: 600_000,
  },
);

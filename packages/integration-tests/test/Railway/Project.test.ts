import * as Railway from "@alchemy.run/railway";
import { recoverDeletedProject } from "@alchemy.run/railway/GraphQL";
import { projectEnvironmentIds } from "@alchemy.run/railway/Project";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwaySdk } from "@distilled.cloud/railway";
import * as Drift from "alchemy/Drift";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { railwayApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const deleteProject = Query.fn((id: string) => RailwaySdk.projectDelete({ id }));

const readProject = Query.fn((id: string) => {
  const project = RailwaySdk.project({ id });
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    workspaceId: project.workspaceId,
  };
});

const readProjectDeletedAt = Query.fn((id: string) => ({
  deletedAt: RailwaySdk.project({ id }).deletedAt,
}));

const waitUntilGone = (projectId: string, workspaceId?: string) =>
  readProjectDeletedAt(projectId).pipe(
    Effect.map((project) => (project.deletedAt != null ? ("gone" as const) : ("found" as const))),
    Effect.catchTags({
      RailwayNotFound: () => Effect.succeed("gone" as const),
      RailwayForbidden: (error) =>
        recoverDeletedProject(projectId, error, "gone" as const, workspaceId),
    }),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, list, and delete a project",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Railway.Project("Site", { description: "v1" });
        }),
      );
      yield* expectFound(Railway.Project.lookup({ projectId: created.projectId }), created);

      expect(created.projectId).toEqual(expect.any(String));
      expect(created.projectId.length).toBeGreaterThan(0);
      expect(created.name).toEqual(expect.any(String));
      expect(created.name.length).toBeGreaterThan(0);
      expect(created.name.length).toBeLessThanOrEqual(32);
      expect(created.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(created.workspaceId).toEqual(expect.any(String));
      expect(created.workspaceId.length).toBeGreaterThan(0);
      expect(created.environmentId).toEqual(expect.any(String));
      expect(created.environmentId.length).toBeGreaterThan(0);
      expect(created.url).toEqual(`https://railway.com/project/${created.projectId}`);

      const fetched = yield* readProject(created.projectId);
      expect(fetched.id).toEqual(created.projectId);
      expect(fetched.name).toEqual(created.name);
      expect(fetched.description).toEqual("v1");
      expect(fetched.workspaceId).toEqual(created.workspaceId);

      const provider = yield* Provider.findProvider(Railway.Project);
      const listed = yield* provider.list();
      const found = listed.find((project) => project.projectId === created.projectId);
      expect(found).toBeDefined();
      expect(found?.name).toEqual(created.name);
      expect(found?.url).toEqual(created.url);
      expect(found?.environmentId).toEqual(created.environmentId);

      const nextName = created.name.slice(0, -1) + (created.name.endsWith("z") ? "y" : "z");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Railway.Project("Site", { name: nextName, description: "v2" });
        }),
      );

      expect(updated.projectId).toEqual(created.projectId);
      expect(updated.name).toEqual(nextName);
      expect(updated.workspaceId).toEqual(created.workspaceId);
      expect(updated.environmentId).toEqual(created.environmentId);
      expect(updated.url).toEqual(created.url);

      const fetchedUpdate = yield* readProject(updated.projectId);
      expect(fetchedUpdate.id).toEqual(updated.projectId);
      expect(fetchedUpdate.name).toEqual(nextName);
      expect(fetchedUpdate.description).toEqual("v2");

      // Fail-closed guards: live project and failed workspace verification must not recover.
      const denied = { _tag: "RailwayForbidden" as const, message: "Not Authorized" };
      const liveGuard = yield* recoverDeletedProject(
        updated.projectId,
        denied,
        "gone" as const,
        updated.workspaceId,
      ).pipe(Effect.flip);
      expect(liveGuard).toBe(denied);

      const invalidWsGuard = yield* recoverDeletedProject(
        updated.projectId,
        denied,
        "gone" as const,
        "00000000-0000-0000-0000-000000000000",
      ).pipe(Effect.flip);
      expect(invalidWsGuard).toBe(denied);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.projectId, created.workspaceId);
      expect(gone).toEqual("gone");

      const deletedLookupExit = yield* Effect.exit(
        stack.plan(
          Railway.Project("lookup-deleted", {
            description: Output.interpolate`${Railway.Project.lookup({ projectId: updated.projectId })}`,
          }),
        ),
      );
      expect(Exit.isFailure(deletedLookupExit)).toBe(true);
      if (Exit.isFailure(deletedLookupExit)) {
        const pretty = Cause.pretty(deletedLookupExit.cause);
        expect(pretty).toContain("LookupNotFoundError");
        expect(pretty).not.toContain("RailwayForbidden");
      }
    }).pipe(logLevel),
  { tags: ["provider:railway", "provider:railway:project", "live"], timeout: 120_000 },
);

test.provider(
  "destroy succeeds when a project and its environment were deleted out of band",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const project = yield* Railway.Project("Gone");
        const environment = yield* Railway.Environment("Staging", { project });
        return { project, environment };
      });
      const created = yield* stack.deploy(program);
      yield* deleteProject(created.project.projectId);
      expect(yield* waitUntilGone(created.project.projectId, created.project.workspaceId)).toEqual(
        "gone",
      );
      expect(yield* projectEnvironmentIds(created.project)).toEqual([]);

      // Drift detection against the out-of-band deleted project exercises Environment.read
      // (both getById and findByName) and Project.read recovering RailwayForbidden.
      const detected = yield* Drift.detect(stack).pipe(Effect.provide(stack.state));
      expect(detected.resources.Gone?.action).toEqual("missing");
      expect(detected.resources.Staging?.action).toEqual("missing");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 120_000,
  },
);

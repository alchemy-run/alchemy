import * as Railway from "@alchemy.run/railway";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { CredentialsFromToken, Railway as RailwaySdk } from "@distilled.cloud/railway";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { railwayApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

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

const readMeWorkspaces = Query.fn(() => {
  const me = RailwaySdk.me();
  return {
    workspace: { id: me.workspace.id, name: me.workspace.name },
    workspaces: me.workspaces.pipe(
      Query.map((workspace) => ({ id: workspace.id, name: workspace.name })),
    ),
  };
});

const readApiTokenWorkspaces = Query.fn(() =>
  RailwaySdk.apiToken().workspaces.pipe(
    Query.map((workspace) => ({ id: workspace.id, name: workspace.name })),
  ),
);

const waitUntilGone = (projectId: string) =>
  readProjectDeletedAt(projectId).pipe(
    Effect.map((project) => (project.deletedAt != null ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed("gone" as const)),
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

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.projectId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:railway", "provider:railway:project", "live"], timeout: 120_000 },
);

describe("Railway workspace environment", { tags: ["unit", "provider:railway", "local"] }, () => {
  it.live(
    "passes through RailwayWorkspaceScopeRequired and wraps unreachable lookups without caching failures",
    () =>
      Effect.gen(function* () {
        const projectRejected = yield* Railway.RailwayEnvironment.current.pipe(
          Effect.provide(
            Railway.fromCredentials().pipe(
              Layer.provide(
                Layer.mergeAll(
                  CredentialsFromToken({
                    token: Redacted.make("project-token"),
                    tokenKind: "project",
                    apiBaseUrl: "http://127.0.0.1:1",
                  }),
                  FetchHttpClient.layer,
                ),
              ),
            ),
          ),
          Effect.flip,
        );
        expect(projectRejected._tag).toBe("Railway.WorkspaceScopeRequired");
        expect(projectRejected.message).toContain("RAILWAY_TOKEN");
        expect(projectRejected.message).toContain("RAILWAY_API_TOKEN");

        const unreachableLayer = Railway.fromCredentials().pipe(
          Layer.provide(
            Layer.mergeAll(
              CredentialsFromToken({
                token: Redacted.make("token"),
                tokenKind: "account",
                apiBaseUrl: "http://127.0.0.1:1",
              }),
              FetchHttpClient.layer,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const firstFailed = yield* Effect.flip(Railway.RailwayEnvironment.current);
          expect(firstFailed._tag).toBe("Railway.WorkspaceLookupFailed");
          expect(firstFailed.message).toContain("GraphQLTransportError");

          const secondFailed = yield* Effect.flip(Railway.RailwayEnvironment.current);
          expect(secondFailed._tag).toBe("Railway.WorkspaceLookupFailed");
          expect(secondFailed.message).toContain("GraphQLTransportError");
          if (
            firstFailed._tag === "Railway.WorkspaceLookupFailed" &&
            secondFailed._tag === "Railway.WorkspaceLookupFailed"
          ) {
            expect(secondFailed.cause).not.toBe(firstFailed.cause);
          }
        }).pipe(Effect.provide(unreachableLayer));
      }),
  );
});

test.provider(
  "resolveWorkspace matches raw Railway workspace lookup and fromCredentials rejects invalid or project tokens",
  () =>
    Effect.gen(function* () {
      const resolved = yield* Railway.resolveWorkspace();
      const fromMe = yield* readMeWorkspaces().pipe(
        Effect.map((me) => (me.workspace.id !== null ? me.workspace : me.workspaces[0])),
        Effect.catchTag(["RailwayForbidden", "RailwayUnauthenticated"], () => Effect.undefined),
      );
      const expected =
        fromMe?.id != null && fromMe.id.length > 0
          ? { id: fromMe.id, name: fromMe.name ?? "" }
          : (yield* readApiTokenWorkspaces())[0];

      expect(expected).toBeDefined();
      expect(resolved).toEqual(expected);

      const first = yield* Railway.RailwayEnvironment.current;
      expect(first.workspaceId).toEqual(resolved.id);
      const second = yield* Railway.RailwayEnvironment.current;
      expect(second).toBe(first);

      const rejected = yield* Railway.RailwayEnvironment.current.pipe(
        Effect.provide(
          Railway.fromCredentials().pipe(
            Layer.provide(
              Layer.mergeAll(
                CredentialsFromToken({
                  token: Redacted.make("invalid"),
                  tokenKind: "account",
                }),
                FetchHttpClient.layer,
              ),
            ),
          ),
        ),
        Effect.flip,
      );
      expect(rejected._tag).toBe("Railway.WorkspaceNotFound");
      expect(rejected.message).toContain("RAILWAY_API_TOKEN");
      expect(rejected.message).toContain("RAILWAY_TOKEN");

      const projectTokenRejected = yield* Railway.RailwayEnvironment.current.pipe(
        Effect.provide(
          Railway.fromCredentials().pipe(
            Layer.provide(
              Layer.mergeAll(
                CredentialsFromToken({
                  token: Redacted.make("invalid"),
                  tokenKind: "project",
                }),
                FetchHttpClient.layer,
              ),
            ),
          ),
        ),
        Effect.flip,
      );
      expect(projectTokenRejected._tag).toBe("Railway.WorkspaceScopeRequired");
      expect(projectTokenRejected.message).toContain("RAILWAY_TOKEN");
      expect(projectTokenRejected.message).toContain("RAILWAY_API_TOKEN");
    }).pipe(logLevel),
  { tags: ["provider:railway", "provider:railway:project", "live"], timeout: 60_000 },
);

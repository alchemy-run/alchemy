import * as Railway from "@alchemy.run/railway";
import { RailwayEnvironment } from "@alchemy.run/railway/Environment";
import { ServiceProvider } from "@alchemy.run/railway/ServiceProvider";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials, GqlTransport } from "@distilled.cloud/railway";
import * as Provider from "alchemy/Provider";
import { noopSession } from "alchemy/Report";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { railwayApi } from "./limit.ts";

// Railway knows the service, which has no instance in the environment yet.
// After `environmentPatchCommit` adds it, the instance appears once
// `serviceInstance` has answered null `pendingReads` times.
let pendingReads = 0;
let instanceRead = false;
const requested: Array<string> = [];

const instance = {
  deletedAt: null,
  source: { image: "hashicorp/http-echo", repo: null },
  region: null,
  sleepApplication: false,
  latestDeployment: null,
  activeDeployments: [],
  buildCommand: null,
  builder: "NIXPACKS",
  cronSchedule: null,
  dockerfilePath: null,
  drainingSeconds: null,
  healthcheckPath: null,
  healthcheckTimeout: null,
  numReplicas: 1,
  overlapSeconds: null,
  preDeployCommand: null,
  restartPolicyMaxRetries: 10,
  restartPolicyType: "ON_FAILURE",
  rootDirectory: null,
  startCommand: null,
  watchPatterns: [],
};

// How Railway answers for an instance it does not have.
const notFound = {
  data: null,
  errors: [
    {
      message: "ServiceInstance not found",
      path: ["serviceInstance"],
      extensions: { code: "NOT_FOUND" },
    },
  ],
};

/** The first request reconcile sends once it holds the instance. */
const pastTheInstance = "reconcile continued past the instance wait";

const { test } = Test.make({
  limit: railwayApi,
  providers: ServiceProvider().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(Credentials, Effect.die("Offline reconcile must not resolve credentials")),
        Layer.succeed(GqlTransport, {
          execute: (request) => {
            const document = request.document;
            requested.push(document);
            if (/\bserviceInstance\(/.test(document)) {
              const added = requested.some((d) => d.includes("environmentPatchCommit("));
              if (!added || pendingReads-- > 0) return Effect.succeed(notFound);
              instanceRead = true;
              return Effect.succeed({ data: { serviceInstance: instance } });
            }
            if (/project\(id: \$\w+\) \{\s*services\(/.test(document)) {
              return Effect.succeed({
                data: {
                  project: {
                    services: {
                      edges: [{ node: { id: "service", name: "echo", deletedAt: null } }],
                      pageInfo: { hasNextPage: false, endCursor: null },
                    },
                  },
                },
              });
            }
            if (/\benvironment\(id:[^{]*\{\s*deletedAt\s*\}/.test(document)) {
              return Effect.succeed({ data: { environment: { deletedAt: null } } });
            }
            if (/\benvironment\(id:[^{]*\{\s*volumeInstances\(/.test(document)) {
              const volumeInstances = {
                edges: [],
                pageInfo: { hasNextPage: false, endCursor: null },
              };
              return Effect.succeed({ data: { environment: { volumeInstances } } });
            }
            if (document.includes("environmentPatchCommit(")) {
              return Effect.succeed({ data: { environmentPatchCommit: "commit" } });
            }
            return Effect.die(pastTheInstance);
          },
        }),
        Layer.succeed(
          RailwayEnvironment,
          Effect.die("Offline reconcile must not resolve environment"),
        ),
      ),
    ),
  ),
});

// The persisted attributes of a Project, which resolve at plan time.
const project = {
  projectId: "project",
  name: "project",
  workspaceId: "workspace",
  environmentId: "environment",
  url: "https://railway.com/project/project",
} satisfies Railway.Project["Attributes"] as unknown as Railway.Project;

/** Reconciles an existing service into an environment it has no instance in yet. */
const reconcile = Effect.gen(function* () {
  requested.length = 0;
  instanceRead = false;
  const provider = yield* Provider.findProvider(Railway.Service);
  const fiber = yield* provider
    .reconcile({
      id: "Echo",
      fqn: "Echo",
      instanceId: "Echo",
      bindings: [],
      session: { ...noopSession, note: () => Effect.void },
      news: { project, name: "echo", image: "hashicorp/http-echo", publicDomain: false },
      olds: undefined,
      output: undefined,
    })
    .pipe(Effect.exit, Effect.forkChild);
  yield* TestClock.adjust("10 minutes");
  return yield* Fiber.join(fiber);
}).pipe(Effect.provide(TestClock.layer()));

const tags = ["unit", "provider:railway", "provider:railway:service", "local"];

describe("Railway.Service instance added to an environment", () => {
  test.provider(
    "waits for Railway to materialize the instance, then continues with it",
    () =>
      Effect.gen(function* () {
        // 30 polls × 2 seconds: longer than a fresh service's fan-out wait.
        pendingReads = 30;
        const exit = yield* reconcile;
        expect(instanceRead).toBe(true);
        expect(String(exit)).toContain(pastTheInstance);
      }),
    { tags, timeout: 30_000 },
  );

  test.provider(
    "fails with Railway.ServicePending when the instance never appears",
    () =>
      Effect.gen(function* () {
        pendingReads = Number.POSITIVE_INFINITY;
        const exit = yield* reconcile;
        expect(exit).toMatchObject({
          _tag: "Failure",
          cause: { reasons: [{ error: { _tag: "Railway.ServicePending", serviceId: "service" } }] },
        });
        expect(requested.filter((d) => d.includes("environmentPatchCommit("))).toHaveLength(1);
      }),
    { tags, timeout: 30_000 },
  );
});

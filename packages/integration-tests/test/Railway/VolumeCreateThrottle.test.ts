import * as Railway from "@alchemy.run/railway";
import { RailwayEnvironment } from "@alchemy.run/railway/Environment";
import { VolumeProvider } from "@alchemy.run/railway/Volume";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials, GqlTransport } from "@distilled.cloud/railway";
import * as Provider from "alchemy/Provider";
import { noopSession } from "alchemy/Report";
import { ResourceContext } from "alchemy/ResourceContext";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { resourceContext } from "../Util/ResourceContext.ts";
import { railwayApi } from "./limit.ts";

// The environment has no volume yet. `volumeCreate` answers `rejection` for
// its first `rejections` calls, then creates the volume.
let rejections = 0;
let rejection = "";
let created = false;
const requested: Array<string> = [];

// How Railway rejects a burst of volume creations (observed live).
const throttled = "Whoa there pal! You are creating volumes too quickly. Try again in a sec";

/** The first request reconcile sends once the volume is created. */
const pastTheCreate = "reconcile continued past the volume create";

const { test } = Test.make({
  limit: railwayApi,
  providers: VolumeProvider().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(Credentials, Effect.die("Offline reconcile must not resolve credentials")),
        Layer.succeed(GqlTransport, {
          execute: (request) => {
            const document = request.document;
            requested.push(document);
            if (created) return Effect.die(pastTheCreate);
            if (document.includes("volumeCreate(")) {
              if (rejections-- > 0) {
                return Effect.succeed({
                  data: null,
                  errors: [
                    {
                      message: rejection,
                      path: ["volumeCreate"],
                      extensions: { code: "BAD_USER_INPUT" },
                    },
                  ],
                });
              }
              created = true;
              return Effect.succeed({ data: { volumeCreate: { id: "volume", name: "volume" } } });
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
            return Effect.die(`unexpected request: ${document}`);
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

/** Reconciles a new volume into an environment. */
const reconcile = Effect.gen(function* () {
  requested.length = 0;
  created = false;
  const provider = yield* Provider.findProvider(Railway.Volume);
  const fiber = yield* provider
    .reconcile({
      id: "Data",
      fqn: "Data",
      instanceId: "Data",
      bindings: [],
      session: { ...noopSession, note: () => Effect.void },
      news: { project, mountPath: "/data" },
      olds: undefined,
      output: undefined,
    })
    .pipe(
      Effect.provideService(ResourceContext, resourceContext("Data", "Data")),
      Effect.exit,
      Effect.forkChild,
    );
  yield* TestClock.adjust("10 minutes");
  return yield* Fiber.join(fiber);
}).pipe(Effect.provide(TestClock.layer()));

const creates = () => requested.filter((d) => d.includes("volumeCreate(")).length;

const tags = ["unit", "provider:railway", "provider:railway:volume", "local"];

describe("Railway.Volume creation Railway throttles", () => {
  test.provider(
    "retries a throttled volumeCreate, then creates the volume",
    () =>
      Effect.gen(function* () {
        rejection = throttled;
        rejections = 3;
        const exit = yield* reconcile;
        expect(created).toBe(true);
        expect(creates()).toBe(4);
        expect(String(exit)).toContain(pastTheCreate);
      }),
    { tags, timeout: 30_000 },
  );

  test.provider(
    "does not retry another validation error",
    () =>
      Effect.gen(function* () {
        rejection = "Invalid mount path";
        rejections = 1;
        const exit = yield* reconcile;
        expect(exit).toMatchObject({
          _tag: "Failure",
          cause: {
            reasons: [{ error: { _tag: "RailwayValidationError", message: "Invalid mount path" } }],
          },
        });
        expect(created).toBe(false);
        expect(creates()).toBe(1);
      }),
    { tags, timeout: 30_000 },
  );
});

import * as Railway from "@alchemy.run/railway";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwayApi } from "@distilled.cloud/railway";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";
import { railwayApi } from "../limit.ts";
import { fileProject } from "../suiteProject.ts";

const railwayProviders = Railway.providers();
const { test } = Test.make({ limit: railwayApi, providers: railwayProviders });
const { sharedPartition } = fileProject(railwayProviders, "RailwayWebsiteStaticSiteProject");

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const fixtureDir = pathe.resolve(
  import.meta.dirname,
  "../../Cloudflare/Website/staticsite-fixture",
);
const tempRoot = pathe.resolve(import.meta.dirname, "../../../.tmp");

const readService = Query.fn((id: string) => ({ deletedAt: RailwayApi.service({ id }).deletedAt }));

const waitUntilGone = (serviceId: string) =>
  readService(serviceId).pipe(
    Effect.map((service) => (service.deletedAt != null ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "StaticSite: build command + outdir, GET index",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const cwd = yield* cloneFixture(fixtureDir, {
        prefix: "alchemy-staticsite-railway-",
        tempRoot,
        entries: ["src", "build.sh"],
      });

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const site = yield* Railway.Website.StaticSite("Blog", {
            project,
            environment,
            cwd,
            command: "bash build.sh",
            shell: true,
            outdir: "dist",
          });
          return { site };
        }),
      );

      const url = deployed.site.url;
      expect(url).toBeDefined();
      expect(url).toMatch(/^https:\/\//);
      expect(deployed.site.service).toBeDefined();

      yield* expectUrlContains(`${url!}/`, "StaticSite fixture v1", {
        timeout: "90 seconds",
        label: "staticsite index",
      });

      const client = yield* HttpClient.HttpClient;
      const health = yield* client.get(`${url!}/health`).pipe(
        Effect.flatMap((res) =>
          res.status === 200 ? res.text : Effect.fail(new Error(`health returned ${res.status}`)),
        ),
        Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 6 }),
      );
      expect(health).toContain("ok");

      const serviceId = deployed.site.service!.serviceId;
      yield* stack.destroy();
      const gone = yield* waitUntilGone(serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "provider:railway:website",
      "live",
    ],
    timeout: 120_000,
  },
);

const createService = Query.fn(
  (input: { projectId: string; environmentId: string; name: string }) => ({
    id: RailwayApi.serviceCreate({
      input: {
        projectId: input.projectId,
        environmentId: input.environmentId,
        name: input.name,
        source: { image: "hashicorp/http-echo" },
      },
    }).id,
  }),
);

const setStartCommand = Query.fn(
  (input: { environmentId: string; serviceId: string; startCommand: string }) =>
    RailwayApi.serviceInstanceUpdate({
      environmentId: input.environmentId,
      serviceId: input.serviceId,
      input: { startCommand: input.startCommand },
    }),
);

const readStartCommand = Query.fn((environmentId: string, serviceId: string) => ({
  startCommand: RailwayApi.serviceInstance({ environmentId, serviceId }).startCommand,
}));

test.provider(
  "StaticSite takes over a service and clears its start command",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const cwd = yield* cloneFixture(fixtureDir, {
        prefix: "alchemy-staticsite-railway-",
        tempRoot,
        entries: ["src", "build.sh"],
      });

      // A service the site takes over, still starting a command of its own.
      const { environment } = yield* sharedPartition;
      const name = `site-${environment.environmentId.slice(0, 8)}`;
      const existing = yield* createService({
        projectId: environment.projectId,
        environmentId: environment.environmentId,
        name,
      });
      yield* setStartCommand({
        environmentId: environment.environmentId,
        serviceId: existing.id,
        startCommand: "/http-echo -text=stale",
      });

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          return yield* Railway.Website.StaticSite("Blog", {
            project,
            environment,
            name,
            cwd,
            command: "bash build.sh",
            shell: true,
            outdir: "dist",
          });
        }).pipe(adopt(true)),
      );

      expect(deployed.service!.serviceId).toEqual(existing.id);
      const instance = yield* readStartCommand(environment.environmentId, existing.id);
      expect(instance.startCommand ?? "").toEqual("");
      yield* expectUrlContains(`${deployed.url!}/`, "StaticSite fixture v1", {
        timeout: "2 minutes",
      });

      yield* stack.destroy();
      expect(yield* waitUntilGone(existing.id)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:service", "provider:railway:website", "live"],
    timeout: 300_000,
  },
);

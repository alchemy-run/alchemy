import * as Railway from "@alchemy.run/railway";
import { serviceIpv6Egress } from "@alchemy.run/railway/ServiceIpv6Egress";
import { activeReplicaRegions, serviceRegionPlacement } from "@alchemy.run/railway/ServiceRegion";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwayApi } from "@distilled.cloud/railway";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { AsyncPing } from "./fixtures/async-ping-fn.ts";
import Ping from "./fixtures/ping.ts";
import { withSuitePartition } from "./fixtures/suite-env.ts";
import { railwayApi } from "./limit.ts";
import { filePartition } from "./suiteProject.ts";

const railwayProviders = Railway.providers();
const { test } = Test.make({ limit: railwayApi, providers: railwayProviders });
const { sharedPartition } = filePartition(railwayProviders, "RailwayFunctionPartition");

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const HTTP_SOURCE = `
Bun.serve({
  hostname: "0.0.0.0",
  port: Number(process.env.PORT ?? 3000),
  fetch() {
    return new Response("ok");
  },
});
`;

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
    environmentId: instance.environmentId,
    source: instance.source.pipe(Query.map((source) => ({ image: source.image }))),
    startCommand: instance.startCommand,
    cronSchedule: instance.cronSchedule,
  };
});

const readBunRuntime = Query.fn(() => {
  const runtime = RailwayApi.functionRuntime({ name: "bun" });
  return { name: runtime.name, latestVersion: { image: runtime.latestVersion.image } };
});

const readEnvironmentConfig = Query.fn((id: string, projectId: string) => ({
  config: RailwayApi.environment({ id, projectId }).config,
}));

const waitUntilGone = (serviceId: string) =>
  readServiceDeletedAt(serviceId).pipe(
    Effect.map((service) => (service.deletedAt != null ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, list, and delete a canvas Function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const ping = yield* Railway.Function("Ping", {
            project,
            environment,
            source: HTTP_SOURCE,
          });
          const job = yield* Railway.Function("Cleanup", {
            project,
            environment,
            source: `console.log("tick");`,
            cronSchedule: "0 * * * *",
          });
          return { project, environment, ping, job };
        }),
      );

      expect(created.ping.serviceId).toEqual(expect.any(String));
      expect(created.ping.serviceId.length).toBeGreaterThan(0);
      expect(created.ping.projectId).toEqual(created.project.projectId);
      expect(created.ping.environmentId).toEqual(created.environment.environmentId);
      expect(created.ping.name).toEqual(expect.any(String));
      expect(created.ping.name.length).toBeGreaterThan(0);
      expect(created.ping.name.length).toBeLessThanOrEqual(32);
      expect(created.ping.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(created.ping.runtime).toEqual("bun");
      expect(created.ping.image).toEqual(expect.any(String));
      expect(Railway.isFunctionImage(created.ping.image)).toEqual(true);
      expect(created.ping.code.hash).toEqual(expect.any(String));
      expect(created.ping.code.hash.length).toBeGreaterThan(0);
      expect(created.ping.domain).toEqual(expect.any(String));
      expect(created.ping.domain).toContain("up.railway.app");
      expect(created.ping.url).toEqual(`https://${created.ping.domain}`);
      expect(created.ping.dnsName).toEqual(`${created.ping.name}.railway.internal`);
      expect(created.ping.rpcToken.length).toBeGreaterThanOrEqual(32);
      expect(created.ping.domainId).toEqual(expect.any(String));
      expect(created.ping.domainId!.length).toBeGreaterThan(0);

      const fetched = yield* readService(created.ping.serviceId);
      expect(fetched.id).toEqual(created.ping.serviceId);
      expect(fetched.name).toEqual(created.ping.name);
      expect(fetched.projectId).toEqual(created.ping.projectId);
      expect(fetched.deletedAt).toBeNull();

      const instance = yield* readServiceInstance(
        created.ping.environmentId,
        created.ping.serviceId,
      );
      expect(instance.serviceId).toEqual(created.ping.serviceId);
      expect(instance.environmentId).toEqual(created.ping.environmentId);
      expect(Railway.isFunctionImage(instance.source?.image)).toEqual(true);
      expect(instance.startCommand).toEqual(expect.stringMatching(/^\.\/run\.sh /));

      const runtime = yield* readBunRuntime();
      expect(runtime.name).toEqual("bun");
      expect(runtime.latestVersion.image.length).toBeGreaterThan(0);
      expect(instance.source?.image).toEqual(runtime.latestVersion.image);

      const provider = yield* Provider.findProvider(Railway.Function);
      const listed = yield* provider.list();
      const found = listed.find((fn) => fn.serviceId === created.ping.serviceId);
      expect(found).toBeDefined();
      expect(found?.name).toEqual(created.ping.name);
      expect(found?.projectId).toEqual(created.ping.projectId);
      expect(Railway.isFunctionImage(found?.image)).toEqual(true);

      const client = yield* HttpClient.HttpClient;
      const body = yield* client.get(created.ping.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200 ? res.text : Effect.fail(new Error(`function returned ${res.status}`)),
        ),
        Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 10 }),
      );
      expect(body).toEqual("ok");

      expect(created.job.serviceId).toEqual(expect.any(String));
      expect(created.job.cronSchedule).toEqual("0 * * * *");
      expect(created.job.url).toBeUndefined();
      expect(created.job.domain).toBeUndefined();
      const jobInstance = yield* readServiceInstance(
        created.job.environmentId,
        created.job.serviceId,
      );
      expect(jobInstance.cronSchedule).toEqual("0 * * * *");
      expect(Railway.isFunctionImage(jobInstance.source?.image)).toEqual(true);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.ping.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

test.provider(
  "create, serve, and delete an async Function (main + fetch, no Effect)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const ping = yield* AsyncPing;
          return { ping };
        }).pipe(withSuitePartition(sharedPartition)),
      );

      expect(created.ping.serviceId).toEqual(expect.any(String));
      expect(created.ping.runtime).toEqual("bun");
      expect(Railway.isFunctionImage(created.ping.image)).toEqual(true);
      expect(created.ping.code.hash).toEqual(expect.any(String));
      expect(created.ping.domain).toContain("up.railway.app");
      expect(created.ping.url).toEqual(`https://${created.ping.domain}`);
      expect(created.ping.dnsName).toEqual(`${created.ping.name}.railway.internal`);

      const instance = yield* readServiceInstance(
        created.ping.environmentId,
        created.ping.serviceId,
      );
      expect(Railway.isFunctionImage(instance.source?.image)).toEqual(true);
      expect(instance.startCommand).toEqual(expect.stringMatching(/^\.\/run\.sh /));
      expect(instance.startCommand!.length).toBeLessThanOrEqual(Railway.FUNCTION_MAX_BYTES);

      const client = yield* HttpClient.HttpClient;
      const body = yield* client.get(created.ping.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200
            ? res.text
            : res.text.pipe(
                Effect.flatMap((text) =>
                  Effect.fail(new Error(`function returned ${res.status}: ${text}`)),
                ),
              ),
        ),
        Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 10 }),
      );
      expect(body).toEqual("ok");

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.ping.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

test.provider.skip(
  "create, serve, and delete an Effect-native Function (canvas start command max 96KB)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const ping = yield* Ping;
          return { ping };
        }).pipe(withSuitePartition(sharedPartition)),
      );

      expect(created.ping.serviceId).toEqual(expect.any(String));
      expect(created.ping.runtime).toEqual("bun");
      expect(Railway.isFunctionImage(created.ping.image)).toEqual(true);
      expect(created.ping.code.hash).toEqual(expect.any(String));
      expect(created.ping.domain).toContain("up.railway.app");
      expect(created.ping.url).toEqual(`https://${created.ping.domain}`);
      expect(created.ping.dnsName).toEqual(`${created.ping.name}.railway.internal`);
      expect(created.ping.rpcToken.length).toBeGreaterThanOrEqual(32);

      const instance = yield* readServiceInstance(
        created.ping.environmentId,
        created.ping.serviceId,
      );
      expect(Railway.isFunctionImage(instance.source?.image)).toEqual(true);
      expect(instance.startCommand).toEqual(expect.stringMatching(/^\.\/run\.sh /));

      const client = yield* HttpClient.HttpClient;
      const body = yield* client.get(created.ping.url!).pipe(
        Effect.timeout("10 seconds"),
        Effect.flatMap((res) =>
          res.status === 200
            ? res.text
            : res.text.pipe(
                Effect.flatMap((text) =>
                  Effect.fail(new Error(`function returned ${res.status}: ${text}`)),
                ),
              ),
        ),
        Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 5 }),
      );
      expect(body).toEqual("ok");

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.ping.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

const placedRegions = (config: unknown, serviceId: string) =>
  activeReplicaRegions(serviceRegionPlacement(config, serviceId)).map((row) => row.region);

test.provider(
  "pin a function to a region and move it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const region = "europe-west4-drams3a";
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const ping = yield* Railway.Function("FnRegion", {
            project,
            environment,
            source: `console.log("tick");`,
            http: false,
            region,
          });
          return { ping };
        }),
      );

      expect(created.ping.region).toEqual(region);
      const createdConfig = yield* readEnvironmentConfig(
        created.ping.environmentId,
        created.ping.projectId,
      );
      expect(placedRegions(createdConfig.config, created.ping.serviceId)).toEqual([region]);

      const moved = "us-west2";
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const ping = yield* Railway.Function("FnRegion", {
            project,
            environment,
            source: `console.log("tick");`,
            http: false,
            region: moved,
          });
          return { ping };
        }),
      );

      expect(updated.ping.serviceId).toEqual(created.ping.serviceId);
      expect(updated.ping.region).toEqual(moved);
      const updatedConfig = yield* readEnvironmentConfig(
        updated.ping.environmentId,
        updated.ping.projectId,
      );
      expect(placedRegions(updatedConfig.config, updated.ping.serviceId)).toEqual([moved]);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.ping.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "set IPv6 egress on a function, leave it alone when omitted, then turn it off",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (ipv6Egress: boolean | undefined) =>
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const ping = yield* Railway.Function("FnIpv6Egress", {
            project,
            environment,
            source: `console.log("tick");`,
            http: false,
            ipv6Egress,
          });
          return { ping };
        });
      const observed = (fn: { environmentId: string; projectId: string; serviceId: string }) =>
        readEnvironmentConfig(fn.environmentId, fn.projectId).pipe(
          Effect.flatMap((environment) => serviceIpv6Egress(environment.config, fn.serviceId)),
        );

      const enabled = program(true);
      const created = yield* stack.deploy(enabled);
      expect(created.ping.ipv6Egress).toEqual(true);
      expect(yield* observed(created.ping)).toEqual(Option.some(true));

      // Deploying the same setting again changes nothing.
      expect((yield* stack.plan(enabled)).resources.FnIpv6Egress?.action).toEqual("noop");

      // Omitted right after `true`, so resetting to the default would show.
      const left = yield* stack.deploy(program(undefined));
      expect(left.ping.serviceId).toEqual(created.ping.serviceId);
      expect(left.ping.ipv6Egress).toEqual(true);
      expect(yield* observed(left.ping)).toEqual(Option.some(true));

      const disabled = yield* stack.deploy(program(false));
      expect(disabled.ping.serviceId).toEqual(created.ping.serviceId);
      expect(disabled.ping.ipv6Egress).toEqual(false);
      expect(yield* observed(disabled.ping)).toEqual(Option.some(false));

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.ping.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "set a function's replica count, with and without a region",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployReplicas = (props: { region?: string; replicas?: number; source?: string }) =>
        stack.deploy(
          Effect.gen(function* () {
            const { project, environment } = yield* sharedPartition;
            const ping = yield* Railway.Function("FnReplicas", {
              project,
              environment,
              http: false,
              ...props,
              source: props.source ?? `console.log("tick");`,
            });
            return { ping };
          }),
        );
      const placed = (fn: { environmentId: string; projectId: string; serviceId: string }) =>
        readEnvironmentConfig(fn.environmentId, fn.projectId).pipe(
          Effect.map((config) =>
            activeReplicaRegions(serviceRegionPlacement(config.config, fn.serviceId)),
          ),
        );

      // No `region`: the count runs in the region Railway placed the function in.
      const created = yield* deployReplicas({ replicas: 2 });
      expect(created.ping.replicas).toEqual(2);
      const createdPlacement = yield* placed(created.ping);
      expect(createdPlacement).toHaveLength(1);
      expect(createdPlacement[0]?.replicas).toEqual(2);

      // `region` alone: the replicas move there and keep their count.
      const region = "europe-west4-drams3a";
      const moved = yield* deployReplicas({ region });
      expect(moved.ping.serviceId).toEqual(created.ping.serviceId);
      expect(moved.ping.region).toEqual(region);
      expect(moved.ping.replicas).toEqual(2);
      expect(yield* placed(moved.ping)).toEqual([{ region, replicas: 2 }]);

      // `replicas` alone changes.
      const scaled = yield* deployReplicas({ region, replicas: 3 });
      expect(scaled.ping.serviceId).toEqual(created.ping.serviceId);
      expect(scaled.ping.replicas).toEqual(3);
      expect(yield* placed(scaled.ping)).toEqual([{ region, replicas: 3 }]);

      // New code with `replicas` omitted: the settings update keeps the count.
      const kept = yield* deployReplicas({ region, source: `console.log("tock");` });
      expect(kept.ping.code.hash).not.toEqual(scaled.ping.code.hash);
      expect(kept.ping.replicas).toEqual(3);
      expect(yield* placed(kept.ping)).toEqual([{ region, replicas: 3 }]);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.ping.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:function",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 240_000,
  },
);

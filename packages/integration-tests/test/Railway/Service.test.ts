import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Railway from "@alchemy.run/railway";
import { serviceBuilder } from "@alchemy.run/railway/ServiceBuilder";
import { serviceCheckSuites } from "@alchemy.run/railway/ServiceChecks";
import { serviceConfigFile } from "@alchemy.run/railway/ServiceConfigFile";
import { serviceImageUpdates } from "@alchemy.run/railway/ServiceImageUpdates";
import { serviceIpv6Egress } from "@alchemy.run/railway/ServiceIpv6Egress";
import { serviceLimitsOf } from "@alchemy.run/railway/ServiceLimits";
import { activeReplicaRegions, serviceRegionPlacement } from "@alchemy.run/railway/ServiceRegion";
import { withEnvironmentConfigLock } from "@alchemy.run/railway/transient";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { type EnvironmentConfig, Railway as RailwayApi } from "@distilled.cloud/railway";
import { adopt } from "alchemy/AdoptPolicy";
import * as Drift from "alchemy/Drift";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as pathe from "pathe";
import { doWork, OtelCollector, waitForWorkSpan, withCollectorUrl } from "../Utils/Telemetry.ts";
import TracedApi from "./fixtures/traced-api.ts";
import { railwayApi } from "./limit.ts";
import { suitePartition } from "./suiteProject.ts";

const { test } = Test.make({
  limit: railwayApi,
  providers: Layer.mergeAll(Railway.providers(), Cloudflare.providers()),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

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
    source: instance.source.pipe(
      Query.map((source) => ({ image: source.image, repo: source.repo })),
    ),
    healthcheckPath: instance.healthcheckPath,
    preDeployCommand: instance.preDeployCommand,
    startCommand: instance.startCommand,
    numReplicas: instance.numReplicas,
    dockerfilePath: instance.dockerfilePath,
    railwayConfigFile: instance.railwayConfigFile,
  };
});

const readLatestDeployment = Query.fn((environmentId: string, serviceId: string) =>
  RailwayApi.serviceInstance({ environmentId, serviceId }).latestDeployment.pipe(
    Query.map((deployment) => ({ id: deployment.id, status: deployment.status })),
  ),
);

const updateServiceInstance = Query.fn(
  (args: { environmentId: string; serviceId: string; railwayConfigFile: string }) =>
    RailwayApi.serviceInstanceUpdate({
      environmentId: args.environmentId,
      serviceId: args.serviceId,
      input: { railwayConfigFile: args.railwayConfigFile },
    }),
);

const readServiceDomains = Query.fn(
  (input: { projectId: string; environmentId: string; serviceId: string }) => ({
    serviceDomains: RailwayApi.domains(input).serviceDomains.pipe(
      Query.map((domain) => ({
        id: domain.id,
        domain: domain.domain,
        targetPort: domain.targetPort,
        deletedAt: domain.deletedAt,
        syncStatus: domain.syncStatus,
      })),
    ),
  }),
);

const environmentPatchCommit = Query.fn(
  (args: {
    environmentId: string;
    commitMessage: string;
    patch: EnvironmentConfig;
    skipDeploys?: boolean;
  }) => RailwayApi.environmentPatchCommit(args),
);

const readAutoDeploy = Query.fn(
  (args: { environmentId: string; projectId: string; serviceId: string }) => ({
    enabled: RailwayApi.serviceInstanceAutoDeployStatus({
      environmentId: args.environmentId,
      projectId: args.projectId,
      serviceId: args.serviceId,
    }).enabled,
  }),
);

const readGithubRepos = Query.fn(() =>
  RailwayApi.githubRepos().pipe(
    Query.map((repo) => ({ fullName: repo.fullName, defaultBranch: repo.defaultBranch })),
  ),
);

const readEnvironmentConfig = Query.fn((id: string, projectId: string) => ({
  config: RailwayApi.environment({ id, projectId }).config,
}));

/** `build.dockerfilePath` for one service in an environment config. */
const serviceDockerfilePath = (config: unknown, serviceId: string) =>
  Schema.decodeUnknownEffect(
    Schema.Struct({
      services: Schema.Record(
        Schema.String,
        Schema.Struct({
          build: Schema.Struct({
            dockerfilePath: Schema.String.pipe(Schema.NullOr, Schema.optional),
          }).pipe(Schema.NullOr, Schema.optional),
        }).pipe(Schema.NullOr),
      ),
    }),
  )(config).pipe(
    Effect.map((decoded) =>
      Option.fromNullishOr(decoded.services[serviceId]?.build?.dockerfilePath),
    ),
  );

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

const waitUntilNoServiceDomains = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
}) =>
  readServiceDomains(input).pipe(
    Effect.map((domains) =>
      domains.serviceDomains.some(
        (domain) =>
          domain.deletedAt == null &&
          domain.syncStatus !== "DELETED" &&
          domain.syncStatus !== "DELETING",
      )
        ? ("found" as const)
        : ("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, serve, list, update, and delete an image service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "nginx:alpine",
            port: 80,
            healthcheckPath: "/",
            preDeploy: { command: "echo predeploy" },
            startCommand: "nginx -g 'daemon off;'",
          });
          return { project, environment, api };
        }),
      );

      expect(created.api.serviceId).toEqual(expect.any(String));
      expect(created.api.serviceId.length).toBeGreaterThan(0);
      expect(created.api.projectId).toEqual(created.project.projectId);
      expect(created.api.environmentId).toEqual(created.environment.environmentId);
      expect(created.api.name).toEqual(expect.any(String));
      expect(created.api.name.length).toBeGreaterThan(0);
      expect(created.api.name.length).toBeLessThanOrEqual(32);
      expect(created.api.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(created.api.port).toEqual(80);
      expect(created.api.domain).toEqual(expect.any(String));
      expect(created.api.domain).toContain("up.railway.app");
      expect(created.api.url).toEqual(`https://${created.api.domain}`);
      expect(created.api.domainId).toEqual(expect.any(String));
      expect(created.api.domainId!.length).toBeGreaterThan(0);

      const fetched = yield* readService(created.api.serviceId);
      expect(fetched.id).toEqual(created.api.serviceId);
      expect(fetched.name).toEqual(created.api.name);
      expect(fetched.projectId).toEqual(created.api.projectId);
      expect(fetched.deletedAt).toBeNull();

      const instance = yield* readServiceInstance(created.api.environmentId, created.api.serviceId);
      expect(instance.serviceId).toEqual(created.api.serviceId);
      expect(instance.environmentId).toEqual(created.api.environmentId);
      expect(instance.source?.image).toEqual(expect.stringContaining("nginx:alpine"));
      expect(instance.healthcheckPath).toEqual("/");
      expect(
        instance.preDeployCommand === "echo predeploy" ||
          (Array.isArray(instance.preDeployCommand) &&
            instance.preDeployCommand.length === 1 &&
            instance.preDeployCommand[0] === "echo predeploy"),
      ).toEqual(true);
      expect(instance.startCommand).toEqual("nginx -g 'daemon off;'");
      // Railway omits numReplicas until you scale; default is one replica.
      expect(instance.numReplicas === null || instance.numReplicas === 1).toEqual(true);
      expect(created.api.healthcheckPath).toEqual("/");
      expect(created.api.replicas === undefined || created.api.replicas === 1).toEqual(true);

      const domains = yield* readServiceDomains({
        environmentId: created.api.environmentId,
        projectId: created.api.projectId,
        serviceId: created.api.serviceId,
      });
      const liveDomain = domains.serviceDomains.find(
        (domain) => domain.deletedAt == null && domain.syncStatus !== "DELETED",
      );
      expect(liveDomain).toBeDefined();
      expect(liveDomain?.domain).toEqual(created.api.domain);
      expect(liveDomain?.targetPort).toEqual(80);

      const provider = yield* Provider.findProvider(Railway.Service);
      const listed = yield* provider.list();
      const found = listed.find((service) => service.serviceId === created.api.serviceId);
      expect(found).toBeDefined();
      expect(found?.name).toEqual(created.api.name);
      expect(found?.projectId).toEqual(created.api.projectId);

      const client = yield* HttpClient.HttpClient;
      const body = yield* client.get(created.api.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200 ? res.text : Effect.fail(new Error(`api returned ${res.status}`)),
        ),
        Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 10 }),
      );
      expect(typeof body).toEqual("string");
      expect(body.length).toBeGreaterThan(0);

      const nextName = created.api.name.slice(0, -1) + (created.api.name.endsWith("z") ? "y" : "z");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "nginx:alpine",
            port: 80,
            name: nextName,
            healthcheckPath: "/",
            preDeploy: { command: null },
            startCommand: null,
          });
          return { project, environment, api };
        }),
      );

      expect(updated.api.serviceId).toEqual(created.api.serviceId);
      expect(updated.api.name).toEqual(nextName);
      expect(updated.api.projectId).toEqual(created.api.projectId);
      expect(updated.api.url).toEqual(created.api.url);

      const updatedInstance = yield* readServiceInstance(
        updated.api.environmentId,
        updated.api.serviceId,
      );
      expect(updatedInstance.healthcheckPath).toEqual("/");
      expect(
        updatedInstance.preDeployCommand == null ||
          (Array.isArray(updatedInstance.preDeployCommand) &&
            updatedInstance.preDeployCommand.length === 0),
      ).toEqual(true);
      // Railway ignores a `null` start command; the provider sends `""` to clear it.
      expect(updatedInstance.startCommand == null || updatedInstance.startCommand === "").toEqual(
        true,
      );

      const fetchedUpdate = yield* readService(updated.api.serviceId);
      expect(fetchedUpdate.id).toEqual(updated.api.serviceId);
      expect(fetchedUpdate.name).toEqual(nextName);

      const privateUpdate = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            name: nextName,
            healthcheckPath: "/health",
            publicDomain: false,
          });
          return { api };
        }),
      );

      expect(privateUpdate.api.serviceId).toEqual(created.api.serviceId);
      expect(privateUpdate.api.dnsName).toEqual(`${nextName}.railway.internal`);
      expect(privateUpdate.api.url).toBeUndefined();
      expect(privateUpdate.api.domain).toBeUndefined();
      expect(privateUpdate.api.domainId).toBeUndefined();
      expect(
        yield* waitUntilNoServiceDomains({
          projectId: privateUpdate.api.projectId,
          environmentId: privateUpdate.api.environmentId,
          serviceId: privateUpdate.api.serviceId,
        }),
      ).toEqual("gone");

      const publicUpdate = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            name: nextName,
            healthcheckPath: "/health",
            publicDomain: true,
          });
          return { api };
        }),
      );

      expect(publicUpdate.api.serviceId).toEqual(created.api.serviceId);
      expect(publicUpdate.api.domainId).toEqual(expect.any(String));
      expect(publicUpdate.api.url).toEqual(`https://${publicUpdate.api.domain}`);
      expect(publicUpdate.api.dnsName).toEqual(`${nextName}.railway.internal`);

      // Add a foreign generated domain. The config map key may not equal
      // the GraphQL id, and list order is not ownership — wait for a new
      // live row rather than assuming `[0] === patch UUID`.
      const liveDomainIds = (domains: {
        serviceDomains: ReadonlyArray<{ id: string; deletedAt: string | null; syncStatus: string }>;
      }) =>
        domains.serviceDomains
          .filter(
            (domain) =>
              domain.deletedAt == null &&
              domain.syncStatus !== "DELETED" &&
              domain.syncStatus !== "DELETING",
          )
          .map((domain) => domain.id);
      const beforeForeign = new Set(
        liveDomainIds(
          yield* readServiceDomains({
            projectId: publicUpdate.api.projectId,
            environmentId: publicUpdate.api.environmentId,
            serviceId: publicUpdate.api.serviceId,
          }),
        ),
      );
      const foreignPatchId = yield* Effect.sync(() => crypto.randomUUID());
      yield* withEnvironmentConfigLock(
        publicUpdate.api.environmentId,
        environmentPatchCommit({
          environmentId: publicUpdate.api.environmentId,
          commitMessage: "Arrange generated domains for ownership test",
          patch: {
            services: {
              [publicUpdate.api.serviceId]: {
                networking: {
                  serviceDomains: { [foreignPatchId]: {}, [publicUpdate.api.domainId!]: {} },
                },
              },
            },
          },
        }),
      );
      const orderedIds = yield* readServiceDomains({
        projectId: publicUpdate.api.projectId,
        environmentId: publicUpdate.api.environmentId,
        serviceId: publicUpdate.api.serviceId,
      }).pipe(
        Effect.map(liveDomainIds),
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (ids) =>
            ids.includes(publicUpdate.api.domainId!) &&
            (ids.includes(foreignPatchId) || ids.some((id) => !beforeForeign.has(id))),
          times: 10,
        }),
      );
      const foreignDomainId =
        orderedIds.find((id) => id === foreignPatchId) ??
        orderedIds.find((id) => !beforeForeign.has(id));
      expect(foreignDomainId).toBeDefined();
      if (foreignDomainId === undefined) {
        return;
      }
      expect(foreignDomainId).not.toEqual(publicUpdate.api.domainId);
      expect(orderedIds).toContain(publicUpdate.api.domainId);

      const publicWithForeignDomain = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            name: nextName,
            healthcheckPath: "/health",
            publicDomain: true,
          });
          return { api };
        }),
      );
      expect(publicWithForeignDomain.api.domainId).toEqual(publicUpdate.api.domainId);

      const privateWithForeignDomain = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            name: nextName,
            healthcheckPath: "/health",
            publicDomain: false,
          });
          return { api };
        }),
      );
      expect(privateWithForeignDomain.api.domainId).toBeUndefined();
      const remainingDomains = yield* readServiceDomains({
        projectId: publicUpdate.api.projectId,
        environmentId: publicUpdate.api.environmentId,
        serviceId: publicUpdate.api.serviceId,
      });
      const remainingIds = remainingDomains.serviceDomains
        .filter((domain) => domain.deletedAt == null && domain.syncStatus !== "DELETED")
        .map((domain) => domain.id);
      expect(remainingIds).toContain(foreignDomainId);
      expect(remainingIds).not.toContain(publicUpdate.api.domainId);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    // Multiple deployment cycles plus deletion need their own lifecycle budget.
    // Leave 30 seconds before the 240-second process cap for failure cleanup.
    timeout: 210_000,
  },
);

test.provider(
  "provision and update a service without starting a deployment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const service = (port: number) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const web = yield* Railway.Service("Web", {
            project,
            environment,
            port,
            publicDomain: false,
            externalDeploy: true,
          });
          return { web };
        });
      const { web } = yield* stack.deploy(service(3000));
      const { serviceId, environmentId } = web;
      const instance = yield* readServiceInstance(environmentId, serviceId);
      expect(instance.source?.image ?? null).toBeNull();
      expect(instance.source?.repo ?? null).toBeNull();
      expect((yield* readLatestDeployment(environmentId, serviceId)) ?? null).toBeNull();
      const updated = yield* stack.deploy(service(3001));
      expect(updated.web.serviceId).toEqual(serviceId);
      expect((yield* readLatestDeployment(environmentId, serviceId)) ?? null).toBeNull();
      expect((yield* stack.plan(service(3001))).resources.Web?.action).toEqual("noop");
      yield* stack.destroy();
      expect(yield* waitUntilGone(serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

test.provider(
  "create, read, and delete a private image service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const worker = yield* Railway.Service("Worker", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          return { worker };
        }),
      );

      expect(created.worker.serviceId).toEqual(expect.any(String));
      expect(created.worker.dnsName).toEqual(`${created.worker.name}.railway.internal`);
      expect(created.worker.url).toBeUndefined();
      expect(created.worker.domain).toBeUndefined();
      expect(created.worker.domainId).toBeUndefined();
      expect(
        yield* waitUntilNoServiceDomains({
          projectId: created.worker.projectId,
          environmentId: created.worker.environmentId,
          serviceId: created.worker.serviceId,
        }),
      ).toEqual("gone");

      // A second deploy exercises refresh/read without claiming or creating a
      // generated domain.
      const refreshed = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const worker = yield* Railway.Service("Worker", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          return { worker };
        }),
      );
      expect(refreshed.worker.serviceId).toEqual(created.worker.serviceId);
      expect(refreshed.worker.dnsName).toEqual(created.worker.dnsName);
      expect(refreshed.worker.url).toBeUndefined();
      expect(refreshed.worker.domain).toBeUndefined();
      expect(refreshed.worker.domainId).toBeUndefined();

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.worker.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

// Prints one marker line, then a tick every second, and serves no HTTP.
const printerProps = {
  image: "alpine:3.20",
  publicDomain: false,
  startCommand:
    "sh -c 'echo alchemy-logs-ready; while true; do echo alchemy-logs-tick; sleep 1; done'",
} as const;

test.provider(
  "logs and tail read a service's runtime output",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const printer = yield* Railway.Service("Printer", {
            project,
            environment,
            ...printerProps,
          });
          return { printer };
        }),
      );

      const provider = yield* Provider.findProvider(Railway.Service);
      const request = {
        id: "Printer",
        fqn: "Printer",
        instanceId: "00000000000000000000000000000000",
        // The log hooks read only `output`; `alchemy logs` passes the stored props.
        props: {} as Railway.ServiceProps,
        output: created.printer,
      };

      // Railway indexes runtime logs a few seconds after they are printed.
      // Wait for a few ticks so the marker isn't the newest line.
      const recent = yield* provider.logs!({ ...request, options: { limit: 500 } }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("3 seconds"),
          until: (lines) =>
            lines.some((line) => line.message === "alchemy-logs-ready") &&
            lines.filter((line) => line.message === "alchemy-logs-tick").length >= 5,
          times: 30,
        }),
      );
      const ready = recent.find((line) => line.message === "alchemy-logs-ready")!;
      expect(ready).toBeDefined();
      expect(
        recent.filter((line) => line.message === "alchemy-logs-tick").length,
      ).toBeGreaterThanOrEqual(5);
      const times = recent.map((line) => line.timestamp.getTime());
      expect(times).toEqual([...times].sort((a, b) => a - b));

      // `since` reads forward from it: the oldest lines in range come back,
      // not the newest ones.
      const since = yield* provider.logs!({
        ...request,
        options: { since: ready.timestamp, limit: 3 },
      });
      expect(since.map((line) => line.message)).toEqual([
        "alchemy-logs-ready",
        "alchemy-logs-tick",
        "alchemy-logs-tick",
      ]);
      for (const line of since) {
        expect(line.timestamp.getTime()).toBeGreaterThanOrEqual(ready.timestamp.getTime());
      }

      // The tail starts at the newest line and emits only what comes after it.
      const newest = recent.at(-1)!.timestamp.getTime();
      const tailed = Array.from(
        yield* provider.tail!(request).pipe(
          Stream.filter((line) => line.message === "alchemy-logs-tick"),
          Stream.take(3),
          Stream.runCollect,
          Effect.timeout("60 seconds"),
        ),
      );
      expect(tailed).toHaveLength(3);
      const tailTimes = tailed.map((line) => line.timestamp.getTime());
      expect(tailTimes[0]).toBeGreaterThan(newest);
      expect(new Set(tailTimes).size).toBe(3);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.printer.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:service", "live"],
    timeout: 210_000,
  },
);

test.provider(
  "deleting one environment's service keeps its instances in other environments",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Railway keeps one service per project with an instance per
      // environment. A second Service with the same name attaches to it.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const staging = yield* Railway.Environment("Staging", { project });
          const prod = yield* Railway.Service("WebProd", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          const stage = yield* Railway.Service("WebStaging", {
            project,
            environment: staging,
            name: prod.name,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          return { prod, stage };
        }),
      );
      expect(created.stage.serviceId).toEqual(created.prod.serviceId);
      expect(created.stage.environmentId).not.toEqual(created.prod.environmentId);
      // The instance added to the fresh environment exists once deploy returns.
      const stagingInstance = yield* readServiceInstance(
        created.stage.environmentId,
        created.stage.serviceId,
      );
      expect(stagingInstance.serviceId).toEqual(created.stage.serviceId);

      // Dropping the staging Service must only delete its instance.
      yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          yield* Railway.Environment("Staging", { project });
          const prod = yield* Railway.Service("WebProd", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          return { prod };
        }),
      );

      const service = yield* readService(created.prod.serviceId);
      expect(service.deletedAt).toBeNull();
      const prodInstance = yield* readServiceInstance(
        created.prod.environmentId,
        created.prod.serviceId,
      );
      expect(prodInstance.serviceId).toEqual(created.prod.serviceId);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.prod.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 240_000,
  },
);

const localContextDir = `${import.meta.dirname}/fixtures/local-context`;

test.provider(
  "create, serve, switch to image, and delete a local Docker context service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Ctx", {
            project,
            environment,
            context: localContextDir,
            port: 80,
            healthcheckPath: "/",
          });
          return { api };
        }),
      );

      expect(created.api.serviceId).toEqual(expect.any(String));
      expect(created.api.domain).toContain("up.railway.app");
      expect(created.api.url).toEqual(`https://${created.api.domain}`);

      const fromContext = yield* readServiceInstance(
        created.api.environmentId,
        created.api.serviceId,
      );
      expect(fromContext.dockerfilePath).toEqual("Dockerfile");

      const client = yield* HttpClient.HttpClient;
      const body = yield* client.get(created.api.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200 ? res.text : Effect.fail(new Error(`api returned ${res.status}`)),
        ),
        Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 10 }),
      );
      expect(typeof body).toEqual("string");
      expect(body.length).toBeGreaterThan(0);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Ctx", {
            project,
            environment,
            image: "nginx:alpine",
            port: 80,
            healthcheckPath: "/",
          });
          return { api };
        }),
      );
      expect(updated.api.serviceId).toEqual(created.api.serviceId);

      const fromImage = yield* readServiceInstance(
        updated.api.environmentId,
        updated.api.serviceId,
      );
      expect(fromImage.source?.image).toEqual(expect.stringContaining("nginx:alpine"));

      const afterImage = yield* client.get(updated.api.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200 ? res.text : Effect.fail(new Error(`api returned ${res.status}`)),
        ),
        Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 10 }),
      );
      expect(typeof afterImage).toEqual("string");
      expect(afterImage.length).toBeGreaterThan(0);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.api.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

// GitHub repo source requires a GitHub App connection on the Railway
// account. The probe always runs and pins the typed gate tag. The
// lifecycle is opt-in via RAILWAY_TEST_GITHUB=1.
const githubEntitled = !!process.env.RAILWAY_TEST_GITHUB;

test.provider(
  "unconnected GitHub surfaces a typed entitlement error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const result = yield* Effect.result(readGithubRepos());
      if (Result.isSuccess(result)) {
        yield* Effect.logInfo(
          `GitHub is connected (${result.success.length} repos); probe is a no-op`,
        );
        yield* stack.destroy();
        return;
      }

      // GitHub App is not connected for this token: GraphQL `Not Authorized`
      // is already the typed `RailwayForbidden` tag (never UnknownRailwayError).
      expect(result.failure._tag === "RailwayForbidden").toBe(true);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:railway", "provider:railway:service", "live"], timeout: 120_000 },
);

test.provider.skipIf(!githubEntitled)(
  "create a github repo service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const repos = yield* readGithubRepos();
      const repo = repos[0];
      expect(repo).toBeDefined();
      expect(repo!.fullName.length).toBeGreaterThan(0);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            repo: repo!.fullName,
            branch: repo!.defaultBranch,
          });
          return { project, environment, api };
        }),
      );

      expect(created.api.serviceId).toEqual(expect.any(String));
      expect(created.api.repo).toEqual(repo!.fullName);

      const instance = yield* readServiceInstance(created.api.environmentId, created.api.serviceId);
      expect(instance.source?.repo).toEqual(repo!.fullName);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 120_000,
  },
);

// Deploys a real repo, so it takes an explicit one instead of the first
// repo the GitHub connection lists: RAILWAY_TEST_GITHUB_REPO=owner/name,
// built from its `main` branch.
const checksRepo = process.env.RAILWAY_TEST_GITHUB_REPO;

test.provider.skipIf(checksRepo === undefined)(
  "wait for checks on a github repo service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (waitForChecks: boolean | undefined) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Checks", {
            project,
            environment,
            repo: checksRepo!,
            branch: "main",
            waitForChecks,
          });
          return { api };
        });
      const observed = (api: { projectId: string; environmentId: string; serviceId: string }) =>
        readEnvironmentConfig(api.environmentId, api.projectId).pipe(
          Effect.flatMap((row) => serviceCheckSuites(row.config, api.serviceId)),
        );

      const enabled = program(true);
      const on = yield* stack.deploy(enabled);
      expect(on.api.waitForChecks).toBe(true);
      expect(yield* observed(on.api)).toBe(true);

      // Deploying the same setting again changes nothing.
      expect((yield* stack.plan(enabled)).resources.Checks?.action).toEqual("noop");

      // `read` agrees with what reconcile returned. Compare only this
      // setting: `deploymentStatus` moves on while the GitHub build runs.
      const target = { name: stack.name, stage: stack.stage };
      const detectWaitForChecks = Drift.detect(target).pipe(
        Effect.map((result) => result.resources.Checks?.attr?.waitForChecks),
        Effect.provide(stack.state),
      );
      expect(yield* detectWaitForChecks).toBe(true);

      // Turned off in the dashboard: drift reports it and repair restores it.
      yield* withEnvironmentConfigLock(
        on.api.environmentId,
        environmentPatchCommit({
          environmentId: on.api.environmentId,
          commitMessage: "Disable wait for CI out of band",
          patch: { services: { [on.api.serviceId]: { source: { checkSuites: false } } } },
          skipDeploys: true,
        }),
      );
      const drifted = yield* detectWaitForChecks.pipe(
        Effect.repeat({
          until: (value) => value === false,
          schedule: Schedule.spaced("2 seconds"),
          times: 15,
        }),
      );
      expect(drifted).toBe(false);
      yield* Drift.repair(target).pipe(Effect.provide(stack.state));
      expect(yield* observed(on.api)).toBe(true);

      // Omitted leaves the setting as it is.
      const kept = yield* stack.deploy(program(undefined));
      expect(kept.api.serviceId).toEqual(on.api.serviceId);
      expect(kept.api.waitForChecks).toBe(true);
      expect(yield* observed(kept.api)).toBe(true);

      const off = yield* stack.deploy(program(false));
      expect(off.api.serviceId).toEqual(on.api.serviceId);
      expect(off.api.waitForChecks).toBe(false);
      expect(yield* observed(off.api)).toBe(false);

      yield* stack.destroy();
      expect(yield* waitUntilGone(on.api.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

// A private image and credentials that can pull it, e.g. a GHCR package and a
// `read:packages` token. The image must start without extra configuration.
const registryImage = process.env.RAILWAY_TEST_REGISTRY_IMAGE;
const registryUsername = process.env.RAILWAY_TEST_REGISTRY_USERNAME;
const registryPassword = process.env.RAILWAY_TEST_REGISTRY_PASSWORD;

test.provider.skipIf(!registryImage || !registryUsername || !registryPassword)(
  "pull a private image and keep its registry credentials without redeploying",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const api = yield* Railway.Service("Registry", {
          project,
          environment,
          image: registryImage!,
          publicDomain: false,
          registryCredentials: {
            username: registryUsername!,
            password: Redacted.make(registryPassword!),
          },
        });
        return { api };
      });

      const created = yield* stack.deploy(program);
      expect(created.api.registryCredentialsHash).toMatch(/^[0-9a-f]{64}$/);
      // Railway pulled the private image and started it.
      const latest = yield* readLatestDeployment(
        created.api.environmentId,
        created.api.serviceId,
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (deployment) =>
            deployment?.status === "SUCCESS" ||
            deployment?.status === "FAILED" ||
            deployment?.status === "CRASHED",
          times: 24,
        }),
      );
      expect(latest?.status).toEqual("SUCCESS");

      // Forcing reconcile with unchanged credentials must not rewrite them,
      // which would redeploy the service.
      const again = yield* stack.deploy(program, { force: true });
      expect(again.api.registryCredentialsHash).toEqual(created.api.registryCredentialsHash);
      const after = yield* readLatestDeployment(again.api.environmentId, again.api.serviceId);
      expect(after?.id).toEqual(latest?.id);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.api.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

const placedRegions = (config: unknown, serviceId: string) =>
  activeReplicaRegions(serviceRegionPlacement(config, serviceId)).map((row) => row.region);

test.provider(
  "pin a service to a region and move it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const region = "europe-west4-drams3a";
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Region", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            region,
          });
          return { api };
        }),
      );

      expect(created.api.region).toEqual(region);
      const createdConfig = yield* readEnvironmentConfig(
        created.api.environmentId,
        created.api.projectId,
      );
      expect(placedRegions(createdConfig.config, created.api.serviceId)).toEqual([region]);

      const moved = "us-west2";
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Region", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            region: moved,
          });
          return { api };
        }),
      );

      expect(updated.api.serviceId).toEqual(created.api.serviceId);
      expect(updated.api.region).toEqual(moved);
      const updatedConfig = yield* readEnvironmentConfig(
        updated.api.environmentId,
        updated.api.projectId,
      );
      expect(placedRegions(updatedConfig.config, updated.api.serviceId)).toEqual([moved]);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "set a service's replica count and resource limits, then change them",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const region = "us-west2";
      const scaled = (replicas: number, limits: Railway.ServiceLimits) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Scaled", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            region,
            replicas,
            limits,
          });
          return { api };
        });
      const placedConfig = (serviceId: string, environmentId: string, projectId: string) =>
        readEnvironmentConfig(environmentId, projectId).pipe(
          Effect.map(({ config }) => ({
            placement: activeReplicaRegions(serviceRegionPlacement(config, serviceId)),
            limits: serviceLimitsOf(config, serviceId),
          })),
        );

      const first = scaled(2, { cpu: 1, memoryBytes: 1_000_000_000 });
      const created = yield* stack.deploy(first);
      expect(created.api.region).toEqual(region);
      expect(created.api.replicas).toEqual(2);
      expect(created.api.limits).toEqual({ cpu: 1, memoryBytes: 1_000_000_000 });
      expect(
        yield* placedConfig(
          created.api.serviceId,
          created.api.environmentId,
          created.api.projectId,
        ),
      ).toEqual({
        placement: [{ region, replicas: 2 }],
        limits: { cpu: 1, memoryBytes: 1_000_000_000 },
      });

      // Deploying the same counts and limits again changes nothing.
      expect((yield* stack.plan(first)).resources.Scaled?.action).toEqual("noop");

      const updated = yield* stack.deploy(scaled(1, { cpu: 2, memoryBytes: 2_000_000_000 }));
      expect(updated.api.serviceId).toEqual(created.api.serviceId);
      expect(updated.api.replicas).toEqual(1);
      expect(updated.api.limits).toEqual({ cpu: 2, memoryBytes: 2_000_000_000 });
      expect(
        yield* placedConfig(
          updated.api.serviceId,
          updated.api.environmentId,
          updated.api.projectId,
        ),
      ).toEqual({
        placement: [{ region, replicas: 1 }],
        limits: { cpu: 2, memoryBytes: 2_000_000_000 },
      });

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 240_000,
  },
);

test.provider(
  "set IPv6 egress, leave it alone when omitted, then turn it off",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (ipv6Egress: boolean | undefined) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Ipv6Egress", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            ipv6Egress,
          });
          return { api };
        });
      const observed = (api: { environmentId: string; projectId: string; serviceId: string }) =>
        readEnvironmentConfig(api.environmentId, api.projectId).pipe(
          Effect.flatMap((environment) => serviceIpv6Egress(environment.config, api.serviceId)),
        );

      const enabled = program(true);
      const created = yield* stack.deploy(enabled);
      expect(created.api.ipv6Egress).toEqual(true);
      expect(yield* observed(created.api)).toEqual(Option.some(true));

      // Deploying the same setting again changes nothing.
      expect((yield* stack.plan(enabled)).resources.Ipv6Egress?.action).toEqual("noop");

      // Omitted right after `true`, so resetting to the default would show.
      const left = yield* stack.deploy(program(undefined));
      expect(left.api.serviceId).toEqual(created.api.serviceId);
      expect(left.api.ipv6Egress).toEqual(true);
      expect(yield* observed(left.api)).toEqual(Option.some(true));

      const disabled = yield* stack.deploy(program(false));
      expect(disabled.api.serviceId).toEqual(created.api.serviceId);
      expect(disabled.api.ipv6Egress).toEqual(false);
      expect(yield* observed(disabled.api)).toEqual(Option.some(false));

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "set DOCKERFILE builder with a custom path, leave it alone when omitted, then switch to RAILPACK",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: { builder?: Railway.ServiceBuilder; dockerfilePath?: string }) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Builder", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            ...props,
          });
          return { api };
        });
      const observed = (api: { environmentId: string; projectId: string; serviceId: string }) =>
        readEnvironmentConfig(api.environmentId, api.projectId).pipe(
          Effect.flatMap((environment) =>
            Effect.all({
              builder: serviceBuilder(environment.config, api.serviceId),
              dockerfilePath: serviceDockerfilePath(environment.config, api.serviceId),
            }),
          ),
        );

      // A Dockerfile path builds with the Dockerfile, so another builder is
      // refused before anything is written.
      const conflict = yield* Effect.result(
        stack.deploy(program({ builder: "RAILPACK", dockerfilePath: "Dockerfile" })),
      );
      expect(Result.isFailure(conflict)).toEqual(true);
      if (Result.isFailure(conflict)) {
        expect(conflict.failure._tag).toEqual("Railway.ServiceBuilderConflict");
      }

      const dockerfile = program({ builder: "DOCKERFILE", dockerfilePath: "build/api.Dockerfile" });
      const created = yield* stack.deploy(dockerfile);
      expect(created.api.builder).toEqual("DOCKERFILE");
      expect(yield* observed(created.api)).toEqual({
        builder: Option.some("DOCKERFILE"),
        dockerfilePath: Option.some("build/api.Dockerfile"),
      });

      // Deploying the same builder again changes nothing.
      expect((yield* stack.plan(dockerfile)).resources.Builder?.action).toEqual("noop");

      // Omitted right after `DOCKERFILE`, so resetting to the default would show.
      const left = yield* stack.deploy(program({}));
      expect(left.api.serviceId).toEqual(created.api.serviceId);
      expect(left.api.builder).toEqual("DOCKERFILE");
      expect((yield* observed(left.api)).builder).toEqual(Option.some("DOCKERFILE"));

      // Leaving DOCKERFILE clears the stored path, or Railway would keep
      // building with the Dockerfile.
      const railpack = yield* stack.deploy(program({ builder: "RAILPACK" }));
      expect(railpack.api.serviceId).toEqual(created.api.serviceId);
      expect(railpack.api.builder).toEqual("RAILPACK");
      expect(yield* observed(railpack.api)).toEqual({
        builder: Option.some("RAILPACK"),
        dockerfilePath: Option.none(),
      });

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "leave configFile alone when omitted and unlink it with null",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (
        configFile: null | undefined,
        options?: { readonly drainingSeconds?: number },
      ) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("ConfigFile", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            ...(options?.drainingSeconds !== undefined
              ? { drainingSeconds: options.drainingSeconds }
              : {}),
            ...(configFile !== undefined ? { configFile } : {}),
          });
          return { api };
        });
      const observed = (api: { environmentId: string; projectId: string; serviceId: string }) =>
        readEnvironmentConfig(api.environmentId, api.projectId).pipe(
          Effect.flatMap((environment) => serviceConfigFile(environment.config, api.serviceId)),
        );

      const created = yield* stack.deploy(program(undefined));
      expect(created.api.configFile).toBeUndefined();
      expect(yield* observed(created.api)).toEqual(Option.none());

      // Populate configFile out of band (`""` is accepted even after Railway
      // deprecated non-empty config-as-code paths) so omitting vs `null` is
      // observable against live Railway.
      yield* withEnvironmentConfigLock(
        created.api.environmentId,
        updateServiceInstance({
          environmentId: created.api.environmentId,
          serviceId: created.api.serviceId,
          railwayConfigFile: "",
        }),
      );
      const linked = yield* observed(created.api).pipe(
        Effect.repeat({
          until: Option.isSome,
          schedule: Schedule.spaced("1 second"),
          times: 10,
        }),
      );
      expect(linked).toEqual(Option.some(""));

      // Omitting `configFile` during an unrelated update leaves the existing
      // value untouched.
      const kept = yield* stack.deploy(program(undefined, { drainingSeconds: 15 }));
      expect(kept.api.serviceId).toEqual(created.api.serviceId);
      expect(kept.api.configFile).toEqual("");
      expect(yield* observed(kept.api)).toEqual(Option.some(""));

      // Passing `null` unlinks configFile from both env config and instance.
      const unlinkedProgram = program(null, { drainingSeconds: 15 });
      const unlinked = yield* stack.deploy(unlinkedProgram);
      expect(unlinked.api.serviceId).toEqual(created.api.serviceId);
      expect(unlinked.api.configFile).toBeUndefined();
      expect(yield* observed(unlinked.api)).toEqual(Option.none());
      const instance = yield* readServiceInstance(
        unlinked.api.environmentId,
        unlinked.api.serviceId,
      );
      expect(instance.railwayConfigFile).toBeNull();

      // Deploying `configFile: null` again changes nothing.
      expect((yield* stack.plan(unlinkedProgram)).resources.ConfigFile?.action).toEqual("noop");

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.api.serviceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "set, change, keep and clear an image update policy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (imageUpdates: Railway.ImageUpdates | undefined, autoUpdates?: boolean) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("ImageUpdates", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
            autoUpdates,
            ...(imageUpdates !== undefined ? { imageUpdates } : {}),
          });
          return { api };
        });
      const observe = (api: { environmentId: string; projectId: string; serviceId: string }) =>
        readEnvironmentConfig(api.environmentId, api.projectId).pipe(
          Effect.flatMap((read) => serviceImageUpdates(read.config, api.serviceId)),
        );

      const policy = {
        type: "patch",
        tagMode: "semver",
        schedule: [{ day: 6, startHour: 2, endHour: 6 }],
      } as const;
      // The auto-deploy toggle off beside a policy: neither overwrites the other.
      const first = program(policy, false);
      const created = yield* stack.deploy(first);
      expect(yield* observe(created.api)).toEqual(policy);
      expect(created.api.imageUpdates).toEqual(policy);
      expect((yield* readAutoDeploy(created.api)).enabled).toBe(false);

      // Deploying the same policy again changes nothing.
      expect((yield* stack.plan(first)).resources.ImageUpdates?.action).toEqual("noop");

      // A fresh deploy reads back exactly what reconcile returned.
      const target = { name: stack.name, stage: stack.stage };
      const baseline = yield* Drift.detect(target).pipe(Effect.provide(stack.state));
      expect(baseline.resources.ImageUpdates?.action).toEqual("unchanged");

      // Disabled in the dashboard: drift reports it and repair restores it.
      yield* withEnvironmentConfigLock(
        created.api.environmentId,
        environmentPatchCommit({
          environmentId: created.api.environmentId,
          commitMessage: "Disable image updates out of band",
          patch: {
            services: {
              [created.api.serviceId]: { source: { autoUpdates: { type: "disabled" } } },
            },
          },
          skipDeploys: true,
        }),
      );
      const drifted = yield* Drift.detect(target).pipe(
        Effect.map((result) => result.resources.ImageUpdates?.action),
        Effect.provide(stack.state),
        Effect.repeat({
          until: (action) => action === "drifted",
          schedule: Schedule.spaced("2 seconds"),
          times: 15,
        }),
      );
      expect(drifted).toEqual("drifted");
      yield* Drift.repair(target).pipe(Effect.provide(stack.state));
      expect(yield* observe(created.api)).toEqual(policy);
      expect((yield* readAutoDeploy(created.api)).enabled).toBe(false);

      const changed = yield* stack.deploy(
        program({
          type: "minor",
          tagMode: "sha",
          schedule: [
            { day: 0, startHour: 0, endHour: 24 },
            { day: 6, startHour: 0, endHour: 24 },
          ],
        }),
      );
      expect(changed.api.serviceId).toEqual(created.api.serviceId);
      const afterChange = yield* observe(changed.api);
      expect(afterChange.type).toEqual("minor");
      expect(afterChange.tagMode).toEqual("sha");
      expect([...(afterChange.schedule ?? [])].sort((a, b) => a.day - b.day)).toEqual([
        { day: 0, startHour: 0, endHour: 24 },
        { day: 6, startHour: 0, endHour: 24 },
      ]);

      // Omitted right after a full policy, so resetting any field would show.
      yield* stack.deploy(program(undefined));
      const afterOmit = yield* observe(changed.api);
      expect(afterOmit.type).toEqual("minor");
      expect(afterOmit.tagMode).toEqual("sha");
      expect([...(afterOmit.schedule ?? [])].sort((a, b) => a.day - b.day)).toEqual([
        { day: 0, startHour: 0, endHour: 24 },
        { day: 6, startHour: 0, endHour: 24 },
      ]);

      // `schedule: []` clears the windows and leaves type and tag mode alone.
      yield* stack.deploy(program({ type: "minor", schedule: [] }));
      const afterClear = yield* observe(changed.api);
      expect(afterClear.type).toEqual("minor");
      expect(afterClear.tagMode).toEqual("sha");
      expect(afterClear.schedule ?? []).toEqual([]);

      yield* stack.deploy(program({ type: "disabled" }));
      expect((yield* observe(changed.api)).type).toEqual("disabled");

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.api.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "a Service program exports spans to the bound OTLP destination",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // The traced program binds the collector url at deploy, so it deploys first.
      const collector = yield* stack.deploy(OtelCollector());
      const api = yield* stack
        .deploy(
          Effect.gen(function* () {
            yield* OtelCollector();
            return yield* TracedApi;
          }),
        )
        .pipe(withCollectorUrl(collector.url!));

      expect(yield* doWork(api.url!, "railway")).toBe("did work railway");
      const traces = yield* waitForWorkSpan(collector.url!, "railway");
      expect(traces).toContain("work:railway");
      expect(traces).toContain("railway-service-e2e");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:service",
      "provider:cloudflare",
      "provider:cloudflare:worker",
      "live",
    ],
    timeout: 600_000,
  },
);

test.provider(
  "a service switched from an image to main drops the image source",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const image = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Service("Switched", {
            project,
            environment,
            image: "hashicorp/http-echo",
            publicDomain: false,
          });
        }),
      );
      const before = yield* readServiceInstance(image.environmentId, image.serviceId);
      expect(before.source?.image).toEqual(expect.stringContaining("hashicorp/http-echo"));

      const hosted = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Service("Switched", {
            project,
            environment,
            main: pathe.resolve(import.meta.dirname, "fixtures", "async-ping.ts"),
            // What runs is checked through its source, not by serving.
            healthcheckPath: null,
          });
        }),
      );
      expect(hosted.serviceId).toEqual(image.serviceId);

      // The upload is what runs: no image or repo source is left to deploy.
      const after = yield* readServiceInstance(hosted.environmentId, hosted.serviceId);
      expect(after.source?.image ?? null).toBeNull();
      expect(after.source?.repo ?? null).toBeNull();

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:service", "live"],
    timeout: 300_000,
  },
);

const readDeploymentTriggers = (projectId: string, environmentId: string, serviceId: string) =>
  Query.items(
    RailwayApi.deploymentTriggers({ projectId, environmentId, serviceId, first: 50 }).pipe(
      Query.map((trigger) => ({ branch: trigger.branch, repository: trigger.repository })),
    ),
  ).pipe(
    Stream.runCollect,
    Effect.map((triggers) => Array.from(triggers)),
  );

// Creating a service with a branch makes Railway create its deployment
// trigger, which it lists only after a while. Needs a repo the token's
// GitHub connection can deploy: RAILWAY_TEST_GITHUB_REPO=owner/name, with
// RAILWAY_TEST_GITHUB_BRANCH (default `main`).
const triggerRepo = process.env.RAILWAY_TEST_GITHUB_REPO;
const triggerBranch = process.env.RAILWAY_TEST_GITHUB_BRANCH ?? "main";

test.provider.skipIf(triggerRepo === undefined)(
  "a github repo service created with a branch keeps one deployment trigger",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { api } = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          const api = yield* Railway.Service("Triggered", {
            project,
            environment,
            repo: triggerRepo!,
            branch: triggerBranch,
          });
          return { api };
        }),
      );

      const triggers = yield* readDeploymentTriggers(
        api.projectId,
        api.environmentId,
        api.serviceId,
      );
      expect(triggers).toEqual([{ branch: triggerBranch, repository: triggerRepo }]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(api.serviceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:service", "live"],
    timeout: 300_000,
  },
);

const createForeignService = Query.fn(
  (input: { projectId: string; environmentId: string; name: string; image: string }) => ({
    id: RailwayApi.serviceCreate({
      input: {
        projectId: input.projectId,
        environmentId: input.environmentId,
        name: input.name,
        source: { image: input.image },
      },
    }).id,
  }),
);

const createForeignServiceDomain = Query.fn(
  (input: { environmentId: string; serviceId: string }) => {
    const created = RailwayApi.serviceDomainCreate({ input });
    return { id: created.id, domain: created.domain };
  },
);

const deleteForeignService = Query.fn((id: string) => RailwayApi.serviceDelete({ id }));

const readVariableNames = Query.fn((projectId: string, environmentId: string, serviceId: string) =>
  RailwayApi.variables({ projectId, environmentId, serviceId, unrendered: true }),
);

test.provider(
  "adopts an existing image service without minting an RPC token",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* stack.deploy(suitePartition);
      const name = `adopt-${environment.environmentId.slice(0, 8)}`;
      const foreign = yield* createForeignService({
        projectId: environment.projectId,
        environmentId: environment.environmentId,
        name,
        image: "hashicorp/http-echo",
      });

      const adopted = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Service("Adopted", {
            project,
            environment,
            name,
            image: "hashicorp/http-echo",
            publicDomain: false,
          }).pipe(adopt(true));
        }),
      );

      expect(adopted.serviceId).toEqual(foreign.id);
      expect(adopted.rpcToken).toEqual("");
      const variables = yield* readVariableNames(
        adopted.projectId,
        adopted.environmentId,
        adopted.serviceId,
      );
      expect(Object.keys(Redacted.value(variables) as Record<string, unknown>)).not.toContain(
        "ALCHEMY_RPC_TOKEN",
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:service", "live"],
    timeout: 300_000,
  },
);

test.provider(
  "adopting a Service takes its existing generated domain",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* stack.deploy(suitePartition);
      const name = `adopt-dom-${environment.environmentId.slice(0, 8)}`;
      const foreign = yield* createForeignService({
        projectId: environment.projectId,
        environmentId: environment.environmentId,
        name,
        image: "hashicorp/http-echo",
      });
      yield* Effect.addFinalizer(() => deleteForeignService(foreign.id).pipe(Effect.ignore));

      // Wait for the foreign service's instance before generating its domain.
      yield* readServiceInstance(environment.environmentId, foreign.id).pipe(
        Effect.catchTag("RailwayNotFound", () => Effect.fail("pending" as const)),
        Effect.retry({
          while: (error) => error === "pending",
          schedule: Schedule.spaced("2 seconds"),
          times: 10,
        }),
      );
      const foreignDomain = yield* createForeignServiceDomain({
        environmentId: environment.environmentId,
        serviceId: foreign.id,
      });

      const liveDomains = () =>
        readServiceDomains({
          projectId: environment.projectId,
          environmentId: environment.environmentId,
          serviceId: foreign.id,
        }).pipe(
          Effect.map(({ serviceDomains }) =>
            serviceDomains.filter(
              (domain) => domain.deletedAt == null && domain.syncStatus !== "DELETED",
            ),
          ),
        );

      const adoptedProgram = (publicDomain: boolean) =>
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
          return yield* Railway.Service("AdoptedDomain", {
            project,
            environment,
            name,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain,
          }).pipe(adopt(true));
        });

      // Adopting the service keeps its domain instead of minting a second one.
      const adopted = yield* stack.deploy(adoptedProgram(true));
      expect(adopted.serviceId).toEqual(foreign.id);
      expect(adopted.domainId).toEqual(foreignDomain.id);
      expect(adopted.domain).toEqual(foreignDomain.domain);
      expect(adopted.url).toEqual(`https://${foreignDomain.domain}`);

      const afterAdopt = yield* liveDomains();
      expect(afterAdopt.map((row) => row.id)).toEqual([foreignDomain.id]);
      expect(afterAdopt[0]?.targetPort).toEqual(5678);

      // Redeploying with the same props is a no-op.
      expect((yield* stack.plan(adoptedProgram(true))).resources.AdoptedDomain?.action).toEqual(
        "noop",
      );

      // The adopted domain is now owned, so `publicDomain: false` deletes it.
      const removed = yield* stack.deploy(adoptedProgram(false));
      expect(removed.serviceId).toEqual(foreign.id);
      expect(removed.domainId).toBeUndefined();
      const afterRemove = yield* liveDomains().pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (rows) => rows.length === 0,
          times: 10,
        }),
      );
      expect(afterRemove).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(foreign.id)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:railway", "provider:railway:service", "live"],
    timeout: 300_000,
  },
);

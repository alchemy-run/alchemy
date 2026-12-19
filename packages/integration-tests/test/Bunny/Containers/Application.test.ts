import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as containers from "@distilled.cloud/bunny/containers";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:containers", "live"];

// A 3 MB public image that answers every request with its `WHOAMI_NAME`.
const IMAGE = "traefik/whoami:v1.10";

class NotServedYet extends Data.TaggedError("NotServedYet")<{
  readonly url: string;
  readonly status: number;
  readonly body: string;
}> {}

/** The body of `url` once it answers 200 and contains `text`. */
const served = (url: string, text: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    const body = yield* response.text;
    if (response.status !== 200 || !body.includes(text)) {
      return yield* new NotServedYet({ url, status: response.status, body: body.slice(0, 200) });
    }
    return body;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));

const waitUntilGone = (appId: string) =>
  containers.getApplication({ appId }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag(["ApplicationNotFound", "NotFound"], () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const container = (app: containers.Application, name: string) =>
  app.containerTemplates.find((template) => template.name === name);

test.provider(
  "deploy an image behind a CDN endpoint, scale it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Whoami", {
            image: IMAGE,
            env: { WHOAMI_NAME: "alchemy-one" },
            endpoints: { web: { port: 80 } },
          });
        }),
      );
      expect(created.status).toEqual("active");
      expect(created.url).toMatch(/^https:\/\/[a-z0-9-]+\.[a-z0-9.-]+$/);
      expect(created.endpoints.web?.type).toEqual("cdn");
      expect(created.endpoints.web?.url).toEqual(created.url);
      expect(created.anycastIps).toEqual([]);
      expect(created.regions).toEqual(["DE"]);

      // The container answers through the CDN endpoint.
      const body = yield* served(`${created.url}/`, "Name: alchemy-one");
      expect(body).toContain("Name: alchemy-one");

      const fetched = yield* containers.getApplication({ appId: created.applicationId });
      expect(fetched.name).toEqual(created.name);
      expect(fetched.autoScaling).toEqual({ min: 1, max: 1 });
      expect(fetched.regionSettings.requiredRegionIds).toEqual(["DE"]);
      expect(container(fetched, "app")?.imageTag).toEqual("v1.10");
      expect(container(fetched, "app")?.environmentVariables).toEqual([
        { name: "WHOAMI_NAME", value: "alchemy-one" },
      ]);
      expect(fetched.containerInstances.length).toBeGreaterThan(0);

      // Scaling and region settings change in place, without a rollout.
      const scaled = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Whoami", {
            image: IMAGE,
            env: { WHOAMI_NAME: "alchemy-one" },
            endpoints: { web: { port: 80 } },
            autoscaling: { min: 1, max: 2 },
            additionalRegions: ["AMS"],
            maxRegions: 2,
            rollingUpdateFailurePolicy: "complete",
          });
        }),
      );
      expect(scaled.applicationId).toEqual(created.applicationId);
      expect(scaled.url).toEqual(created.url);
      expect(scaled.status).toEqual("active");

      const refetched = yield* containers.getApplication({ appId: created.applicationId });
      expect(refetched.autoScaling).toEqual({ min: 1, max: 2 });
      expect([...refetched.regionSettings.allowedRegionIds].sort()).toEqual(["AMS", "DE"]);
      expect(refetched.regionSettings.maxAllowedRegions).toEqual(2);
      expect(refetched.rollingUpdateFailurePolicy).toEqual("complete");
      expect(container(refetched, "app")?.id).toEqual(created.containers.app);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Whoami", {
            image: IMAGE,
            env: { WHOAMI_NAME: "alchemy-one" },
            endpoints: { web: { port: 80 } },
            autoscaling: { min: 1, max: 2 },
            additionalRegions: ["AMS"],
            maxRegions: 2,
            rollingUpdateFailurePolicy: "complete",
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.applicationId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "configure containers, endpoints and volumes of an undeployed application",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Configured", {
            image: IMAGE,
            env: { MODE: "one" },
            endpoints: { web: { port: 80 } },
            deploy: false,
          });
        }),
      );
      expect(created.status).toEqual("inactive");
      expect(Object.keys(created.containers)).toEqual(["app"]);
      expect(created.volumes).toEqual({});

      // Every aspect of the configuration changes in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Configured", {
            image: IMAGE,
            command: ["/whoami"],
            args: ["--verbose"],
            env: { MODE: "two", TOKEN: Redacted.make("s3cret") },
            probes: {
              readiness: { type: "http", port: 80, path: "/health", periodSeconds: 15 },
              liveness: { type: "tcp", port: 80 },
            },
            endpoints: {
              web: { port: 80, forceSsl: false },
              sticky: { port: 80, stickySessions: { headers: ["X-Forwarded-For"] } },
              raw: { type: "anycast", ports: [{ containerPort: 80, exposedPort: 8080 }] },
            },
            volumes: { data: { size: 1 } },
            volumeMounts: { data: "/data" },
            containers: {
              side: { image: IMAGE, env: { WHOAMI_PORT_NUMBER: "8081" } },
            },
            deploy: false,
          });
        }),
      );
      expect(updated.applicationId).toEqual(created.applicationId);
      expect(updated.status).toEqual("inactive");
      expect(updated.containers.app).toEqual(created.containers.app);
      expect(Object.keys(updated.containers).sort()).toEqual(["app", "side"]);
      expect(updated.volumes).toEqual({ data: 1 });
      expect(updated.endpoints.web?.host).toEqual(created.endpoints.web?.host);
      expect(updated.endpoints.raw?.type).toEqual("anycast");
      expect(updated.anycastIps).toEqual([updated.endpoints.raw?.ip]);
      expect(updated.endpoints.raw?.ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      const fetched = yield* containers.getApplication({ appId: created.applicationId });
      const main = container(fetched, "app");
      expect(main?.entryPoint.commandArray).toEqual(["/whoami"]);
      expect(main?.entryPoint.argumentsArray).toEqual(["--verbose"]);
      expect(
        [...(main?.environmentVariables ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1)),
      ).toEqual([
        { name: "MODE", value: "two" },
        { name: "TOKEN", value: "s3cret" },
      ]);
      expect(main?.probes.readiness?.httpGet?.request).toEqual({ path: "/health", portNumber: 80 });
      expect(main?.probes.readiness?.periodSeconds).toEqual(15);
      expect(main?.probes.liveness?.tcpSocket?.request).toEqual({ portNumber: 80 });
      expect(main?.probes.startup).toBeNull();
      expect(main?.volumeMounts).toEqual([{ name: "data", mountPath: "/data" }]);
      expect(main?.endpoints.map((endpoint) => endpoint.displayName).sort()).toEqual([
        "raw",
        "sticky",
        "web",
      ]);
      expect(
        main?.endpoints.find((endpoint) => endpoint.displayName === "web")?.isSslEnabled,
      ).toEqual(false);
      expect(
        main?.endpoints.find((endpoint) => endpoint.displayName === "sticky")?.stickySessions
          ?.sessionHeaders,
      ).toEqual(["X-Forwarded-For"]);
      expect(container(fetched, "side")?.environmentVariables).toEqual([
        { name: "WHOAMI_PORT_NUMBER", value: "8081" },
      ]);
      expect(fetched.volumes).toEqual([{ name: "data", size: 1 }]);

      // Removing them from the props removes them from the application.
      const reduced = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Configured", {
            image: IMAGE,
            env: { MODE: "two" },
            endpoints: { web: { port: 80, forceSsl: false } },
            deploy: false,
          });
        }),
      );
      expect(reduced.applicationId).toEqual(created.applicationId);
      expect(Object.keys(reduced.containers)).toEqual(["app"]);
      expect(Object.keys(reduced.endpoints)).toEqual(["web"]);
      expect(reduced.anycastIps).toEqual([]);
      expect(reduced.volumes).toEqual({});

      const refetched = yield* containers.getApplication({ appId: created.applicationId });
      const reducedMain = container(refetched, "app");
      expect(refetched.containerTemplates.length).toEqual(1);
      expect(refetched.volumes).toEqual([]);
      expect(reducedMain?.entryPoint.commandArray).toEqual([]);
      expect(reducedMain?.environmentVariables).toEqual([{ name: "MODE", value: "two" }]);
      expect(reducedMain?.probes.readiness).toBeNull();
      expect(reducedMain?.probes.liveness).toBeNull();
      expect(reducedMain?.volumeMounts).toEqual([]);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Configured", {
            image: IMAGE,
            env: { MODE: "two" },
            endpoints: { web: { port: 80, forceSsl: false } },
            deploy: false,
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.applicationId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the name changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const stage = stack.stage.toLowerCase().replace(/[^a-z0-9]+/g, "-");

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Named", {
            name: `alchemy-test-${stage}-app-one`,
            image: IMAGE,
            deploy: false,
          });
        }),
      );
      expect(first.name).toEqual(`alchemy-test-${stage}-app-one`);

      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Named", {
            name: `alchemy-test-${stage}-app-two`,
            image: IMAGE,
            deploy: false,
          });
        }),
      );
      expect(second.applicationId).not.toEqual(first.applicationId);
      expect(second.name).toEqual(`alchemy-test-${stage}-app-two`);
      expect(yield* waitUntilGone(first.applicationId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.applicationId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "pull an image through a registry",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // registry.k8s.io answers any credentials, so no real secret is needed.
      const { app, registry } = yield* stack.deploy(
        Effect.gen(function* () {
          const registry = yield* Bunny.Containers.Registry("Images", {
            type: "oci",
            hostName: "registry.k8s.io",
            userName: "alchemy",
            password: Redacted.make("password"),
          });
          const app = yield* Bunny.Containers.Application("Paused", {
            image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1",
            registry: registry.registryId,
            deploy: false,
          });
          return { app, registry };
        }),
      );
      const fetched = yield* containers.getApplication({ appId: app.applicationId });
      expect(container(fetched, "app")?.imageRegistryId).toEqual(`${registry.registryId}`);
      expect(container(fetched, "app")?.imageName).toEqual("busybox");
      expect(container(fetched, "app")?.imageTag).toEqual("1.36.1-1");

      // The registry is deleted after the application that uses it.
      yield* stack.destroy();
      expect(yield* waitUntilGone(app.applicationId)).toEqual("gone");
      const registries = yield* containers.listContainerRegistries({});
      expect((registries.items ?? []).map((item) => item.id)).not.toContain(registry.registryId);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an image no registry has fails with a typed error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const error = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* Bunny.Containers.Application("Missing", {
              image: "traefik/whoami:no-such-tag-alchemy",
            });
          }),
        )
        .pipe(Effect.flip);
      expect(`${error}`).toContain("ApplicationImageNotFound");

      yield* stack.destroy();
    }),
  { tags, timeout: 60_000 },
);

// A container change starts a rolling update that takes about 90 seconds for
// one instance, past the per-test budget. Run with BUNNY_TEST_SLOW=1; one run
// costs well under a cent.
test.provider.skipIf(!process.env.BUNNY_TEST_SLOW)(
  "roll out an environment change to a running application",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Rolling", {
            image: IMAGE,
            env: { WHOAMI_NAME: "alchemy-one" },
            endpoints: { web: { port: 80 } },
          });
        }),
      );
      yield* served(`${created.url}/?v=1`, "Name: alchemy-one");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Application("Rolling", {
            image: IMAGE,
            env: { WHOAMI_NAME: "alchemy-two" },
            endpoints: { web: { port: 80 } },
            autoscaling: { min: 1, max: 2 },
          });
        }),
      );
      expect(updated.applicationId).toEqual(created.applicationId);
      expect(updated.url).toEqual(created.url);
      expect(updated.status).toEqual("active");

      const fetched = yield* containers.getApplication({ appId: created.applicationId });
      expect(container(fetched, "app")?.environmentVariables).toEqual([
        { name: "WHOAMI_NAME", value: "alchemy-two" },
      ]);
      expect(fetched.autoScaling).toEqual({ min: 1, max: 2 });
      const body = yield* served(`${created.url}/?v=2`, "Name: alchemy-two");
      expect(body).toContain("Name: alchemy-two");

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.applicationId)).toEqual("gone");
    }),
  { tags, timeout: 300_000 },
);

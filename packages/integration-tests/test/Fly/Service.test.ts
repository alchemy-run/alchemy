import { fileURLToPath, pathToFileURL } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Fly from "@alchemy.run/fly";
import { resolveOrgSlug } from "@alchemy.run/fly/Environment";
import { ACTION_ALL, attenuate } from "@alchemy.run/fly/Macaroon";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { scratchStack } from "@alchemy.run/test/Core";
import { Query } from "@distilled.cloud/core/query";
import { Credentials } from "@distilled.cloud/fly-io";
import { Fly as FlyGraphQL, GraphQLLive } from "@distilled.cloud/fly-io/GraphQL";
import * as machines from "@distilled.cloud/fly-io/machines";
import { resolveMainPath } from "alchemy/Bundle/TempRoot";
import * as Drift from "alchemy/Drift";
import * as Gateway from "alchemy/Gateway";
import * as Provider from "alchemy/Provider";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { testName } from "../names.ts";
import { doWork, OtelCollector, waitForWorkSpan, withCollectorUrl } from "../Utils/Telemetry.ts";
import Api from "./fixtures/api.ts";
import BoundSecretsApi from "./fixtures/bound-secrets.ts";
import ChecksApi, { ChecksSite } from "./fixtures/checks-api.ts";
import { ECHO_BODY, Echo } from "./fixtures/echo.ts";
import { fetchFrom, fetchOnce, nginx } from "./fixtures/flycast.ts";
import RegionalApi from "./fixtures/regional-api.ts";
import { Ping, Pong } from "./fixtures/rpc-cycle.ts";
import RpcGateway from "./fixtures/rpc-gateway.ts";
import RpcOrders, { ORDERS } from "./fixtures/rpc-orders.ts";
import PingLive from "./fixtures/rpc-ping.ts";
import PongLive from "./fixtures/rpc-pong.ts";
import RpcStranger from "./fixtures/rpc-stranger.ts";
import RpcUsers, { USERS } from "./fixtures/rpc-users.ts";
import SecureGateway from "./fixtures/secure-gateway.ts";
import SecureUsers, { SECURE_USERS_BODY } from "./fixtures/secure-users.ts";
import { API_PORT, MARKER, Site, VOLUME_PATH } from "./fixtures/shared.ts";
import TracedApi, { TracedSite } from "./fixtures/traced.ts";
import UnhealthyApi, { UnhealthySite } from "./fixtures/unhealthy-api.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { expectGeneratedAppName, longAppName } from "./names.ts";
import { waitUntilVolumeGone } from "./volume.ts";

const { test } = Test.make({
  limit: flyApi,
  providers: Layer.mergeAll(Fly.providers(), Cloudflare.providers(), GraphQLLive),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilGone = (appName: string, machineId: string) =>
  machines
    .getMachine({
      app_name: appName,
      machine_id: machineId,
    })
    .pipe(
      Effect.map((machine) =>
        machine.state === "destroyed" ? ("gone" as const) : ("found" as const),
      ),
      Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (status) => status === "gone",
        times: 10,
      }),
    );

// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("Service", () => {
  test.provider(
    "deploy token probe is typed",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const app = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("TokenSite");
          }),
        );

        const minted = yield* machines.createAppDeployToken({
          app_name: app.appName,
        });
        // fly-io marks the deploy token sensitive, so it decodes as `Redacted`.
        expect(Redacted.isRedacted(minted.token)).toBe(true);
        expect(Redacted.value(minted.token as Redacted.Redacted<string>).length).toBeGreaterThan(0);

        yield* stack.destroy();
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:service",
        "live",
      ],
      timeout: 90_000,
    },
  );

  test.provider(
    "create, serve, mount, and delete a service",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Site;
            const ip = yield* Fly.IpAssignment("Shared", {
              app,
              type: "shared_v4",
            });
            const api = yield* Api;
            return { app, ip, api };
          }),
        );
        yield* expectFound(
          Fly.Service.lookup({
            appName: deployed.api.appName,
            name: deployed.api.baseName ?? deployed.api.name,
          }),
          deployed.api,
          // The bundled program's hash and the App secrets the Service
          // wrote are this stack's record, not Fly's.
          { ignore: ["code", "secrets", "secretsVersion"] },
        );

        expect(deployed.api.machineId).toEqual(expect.any(String));
        expect(deployed.api.machineId.length).toBeGreaterThan(0);
        expect(deployed.api.machineIds).toEqual([deployed.api.machineId]);
        expect(deployed.api.count).toEqual(1);
        expect(deployed.api.appName).toEqual(deployed.app.appName);
        expect(deployed.api.name).toEqual(expect.any(String));
        expect(deployed.api.region).toEqual("iad");
        expect(deployed.api.state).toEqual("started");
        expect(deployed.api.url).toEqual(`https://${deployed.app.appName}.fly.dev`);
        expect(deployed.api.code.hash).toEqual(expect.any(String));
        expect(deployed.api.code.hash.length).toBeGreaterThan(0);
        expect(deployed.api.mounts[0]?.path).toEqual(VOLUME_PATH);
        expect(deployed.api.mounts[0]?.volumeId).toEqual(expect.any(String));

        const fetched = yield* machines.getMachine({
          app_name: deployed.api.appName,
          machine_id: deployed.api.machineId,
        });
        expect(fetched.id).toEqual(deployed.api.machineId);
        expect(fetched.name).toEqual(deployed.api.name);
        expect(fetched.region).toEqual("iad");
        expect(fetched.state).toEqual("started");
        expect(fetched.config?.metadata?.["alchemy.type"]).toEqual("Fly.Service");
        expect(fetched.config?.metadata?.["alchemy.stack"]).toEqual(expect.any(String));
        expect(deployed.app.internalNumericId).toEqual(expect.any(Number));
        expect(fetched.config?.image).toEqual(
          `registry.fly.io/${deployed.app.appName}:code-${deployed.api.code.hash}-${deployed.app.internalNumericId}`,
        );
        expect(fetched.config?.mounts?.[0]?.path).toEqual(VOLUME_PATH);
        expect(fetched.config?.mounts?.[0]?.volume).toEqual(deployed.api.mounts[0]?.volumeId);
        expect(fetched.config?.metadata?.["alchemy.replica"]).toEqual("0");
        expect(fetched.config?.guest?.cpus).toEqual(1);
        expect(fetched.config?.guest?.memory_mb).toEqual(256);
        const defaultCheck = fetched.config?.services?.[0]?.checks?.[0];
        expect(defaultCheck?.type).toEqual("tcp");
        expect(defaultCheck?.port).toEqual(API_PORT);
        expect(defaultCheck?.interval).toEqual("10s");
        expect(defaultCheck?.timeout).toEqual("2s");
        expect(defaultCheck?.grace_period).toEqual("30s");

        const liveVolume = yield* machines.getVolumeById({
          app_name: deployed.api.appName,
          volume_id: deployed.api.mounts[0]!.volumeId,
        });
        expect(liveVolume.attached_machine_id).toEqual(deployed.api.machineId);

        const provider = yield* Provider.findProvider(Fly.Service);
        const all = yield* provider.list();
        const found = all.find((service) => service.machineId === deployed.api.machineId);
        expect(found).toBeDefined();
        expect(found?.appName).toEqual(deployed.api.appName);
        expect(found?.name).toEqual(deployed.api.name);
        expect(found?.region).toEqual("iad");

        const body = yield* HttpClient.get(deployed.api.url!).pipe(
          Effect.flatMap((res) =>
            res.status === 200 ? res.json : Effect.fail(new Error(`api returned ${res.status}`)),
          ),
          Effect.retry({
            schedule: Schedule.spaced("4 seconds"),
            times: 10,
          }),
          Effect.map((value) => value as { text: string; path: string }),
        );
        expect(body.path).toEqual(VOLUME_PATH);
        expect(body.text).toEqual(MARKER);

        yield* stack.destroy();

        const gone = yield* waitUntilGone(deployed.api.appName, deployed.api.machineId);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "provider:fly:service",
        "provider:fly:volume",
        "live",
      ],
      timeout: 180_000,
    },
  );

  test.provider(
    "destroy recovers a service and its volumes after initial checks fail",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(UnhealthySite);
        const result = yield* stack.deploy(UnhealthyApi).pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure).toMatchObject({
            _tag: "Fly.ReplicaChecksNotPassing",
          });
        }
        const live = yield* machines.listMachines({ app_name: app.appName });
        expect(live.filter((machine) => machine.state !== "destroyed")).toHaveLength(1);
        const volumes = yield* machines.listVolumes({ app_name: app.appName });
        expect(volumes).toHaveLength(2);
        const attached = volumes.find((volume) => volume.attached_machine_id === live[0]?.id);
        expect(attached).toBeDefined();
        const blocked = yield* machines
          .deleteVolume({
            app_name: app.appName,
            volume_id: attached!.id!,
          })
          .pipe(Effect.flip);
        expect(blocked._tag).toBe("VolumeAttached");
        yield* stack.destroy();
        for (const machine of live) {
          expect(yield* waitUntilGone(app.appName, machine.id!)).toBe("gone");
        }
        for (const volume of volumes) {
          const missing = yield* machines
            .getVolumeById({
              app_name: app.appName,
              volume_id: volume.id!,
            })
            .pipe(Effect.flip);
          expect(missing._tag).toBe("NotFound");
        }
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:service",
        "provider:fly:volume",
        "live",
      ],
      timeout: 180_000,
    },
  );

  test.provider(
    "creates a custom service check and reports it passing",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* ChecksSite;
            const service = yield* ChecksApi;
            return { app, service };
          }),
        );

        const live = yield* machines.getMachine({
          app_name: deployed.app.appName,
          machine_id: deployed.service.machineId,
        });
        const check = live.config?.services?.[0]?.checks?.[0];
        expect(check?.type).toEqual("http");
        expect(check?.port).toEqual(API_PORT);
        expect(check?.method).toEqual("GET");
        expect(check?.path).toEqual("/health");
        expect(check?.protocol).toEqual("http");
        expect(check?.interval).toEqual("15s");
        expect(check?.timeout).toEqual("3s");
        expect(check?.grace_period).toEqual("20s");

        const serviceChecks =
          live.checks?.filter((check) => check.name?.startsWith("servicecheck-")) ?? [];
        expect(serviceChecks).toHaveLength(1);
        expect(serviceChecks[0]?.name).toEqual(`servicecheck-00-http-${API_PORT}`);
        expect(serviceChecks[0]?.status).toEqual("passing");

        yield* stack.destroy();

        const gone = yield* waitUntilGone(deployed.service.appName, deployed.service.machineId);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:service",
        "live",
      ],
      timeout: 180_000,
    },
  );

  const ownedTags = [
    "provider:fly",
    "provider:fly:app",
    "provider:fly:machine",
    "provider:fly:service",
    "live",
  ];

  /** Observed address kinds on an App. */
  const addressKinds = (appName: string) =>
    machines
      .listAppIPAssignments({ app_name: appName })
      .pipe(
        Effect.map((res) =>
          (res.ips ?? [])
            .map((ip) =>
              ip.network !== undefined && ip.network !== null
                ? "flycast"
                : ip.shared === true
                  ? "shared_v4"
                  : (ip.ip ?? "").includes(":")
                    ? "v6"
                    : "v4",
            )
            .sort(),
        ),
      );

  // Fly's Machines API can keep serving a deleted App as `pending` for hours;
  // its GraphQL API reports it gone.
  const appGone = (appName: string) =>
    machines.getApp({ app_name: appName }).pipe(
      Effect.flatMap((app) =>
        app.status === "pending"
          ? Query.fn(() =>
              FlyGraphQL.app({ name: appName }).pipe(Query.map((found) => found.id)),
            )().pipe(
              Effect.map((id) => !id),
              Effect.catchTag("FlyNotFound", () => Effect.succeed(true)),
            )
          : Effect.succeed(false),
      ),
      Effect.catchTag("NotFound", () => Effect.succeed(true)),
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (gone) => gone,
        times: 10,
      }),
    );

  /** Names of the organization's Apps on `network`. */
  const appsOnNetwork = (network: string) =>
    Effect.gen(function* () {
      const org_slug = yield* resolveOrgSlug();
      const { apps } = yield* machines.listApps({ org_slug });
      return (apps ?? []).flatMap((app) => (app.name && app.network === network ? [app.name] : []));
    });

  // An image build sits between a Service creating its own App and starting
  // its Machines. A deploy interrupted there leaves an App with nothing in it,
  // which destroy must still find and delete.
  test.provider(
    "destroy deletes the App of a Service whose deploy was interrupted before its Machines started",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        // A network only this test uses identifies its App among the Apps
        // other tests create concurrently.
        const network = testName("interrupted-echo");
        expect(yield* appsOnNetwork(network)).toEqual([]);

        // Interrupt the deploy as soon as the Service's App appears.
        const created = yield* Effect.raceFirst(
          stack.deploy(Echo({ network })).pipe(Effect.as(undefined)),
          appsOnNetwork(network).pipe(
            Effect.map((names) => names[0]),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (name) => name !== undefined,
              times: 120,
            }),
          ),
        );
        expect(created).toEqual(expect.any(String));

        yield* stack.destroy();
        expect(yield* appGone(created!)).toBe(true);
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:service", "live"],
      timeout: 300_000,
    },
  );

  const getText = (url: string) =>
    HttpClient.get(url).pipe(
      Effect.flatMap((res) =>
        res.status === 200
          ? res.text
          : res.text.pipe(
              Effect.flatMap((body) =>
                Effect.fail(new Error(`${url} returned ${res.status}: ${body}`)),
              ),
            ),
      ),
      Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 15 }),
    );

  test.provider(
    "a Service owns its App and serves its public url",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const owned = yield* stack.deploy(Echo());
        expect(owned.ownsApp).toBe(true);
        expectGeneratedAppName(stack, "Echo", owned.appName);
        expect(owned.url).toEqual(`https://${owned.appName}.fly.dev`);
        // Public Services get a plain-HTTP binding port for bound callers.
        expect(owned.privateUrl).toEqual(`http://${owned.appName}.flycast:7780`);
        // Port 80 only redirects to HTTPS, so it is not an endpoint.
        expect(owned.endpoints).toEqual([
          {
            host: `${owned.appName}.fly.dev`,
            port: 443,
            internalPort: 3000,
            protocol: "tcp",
            handlers: ["tls", "http"],
            url: `https://${owned.appName}.fly.dev`,
          },
        ]);
        expect(yield* addressKinds(owned.appName)).toEqual(["flycast", "shared_v4", "v6"]);
        expect(yield* getText(owned.url!)).toEqual(ECHO_BODY);

        // A network change replaces the Service even while another prop
        // waits on a resource this deploy creates.
        const moving = yield* stack.plan(
          Effect.gen(function* () {
            const peer = yield* Fly.App("EchoPeerSite");
            return yield* Echo({
              network: testName("echo-moved"),
              env: { PEER_URL: peer.url },
            });
          }),
        );
        expect(moving.resources.Echo?.action).toEqual("replace");

        // Moving into a shared App replaces the Service and deletes its App.
        const moved = yield* stack.deploy(
          Effect.gen(function* () {
            const site = yield* Fly.App("EchoSharedSite");
            return yield* Echo({ app: site });
          }),
        );
        expect(moved.ownsApp).toBe(false);
        expect(moved.appName).not.toEqual(owned.appName);
        expect(moved.url).toEqual(`https://${moved.appName}.fly.dev`);
        expect(moved.privateUrl).toEqual(`http://${moved.appName}.flycast:7780`);
        expect(yield* appGone(owned.appName)).toBe(true);

        yield* stack.destroy();
        expect(yield* appGone(moved.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 300_000 },
  );

  test.provider(
    "a Service keeps an explicit App name longer than 30 characters and repairs out-of-band image drift",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const name = longAppName(stack.stage, "fly-long-echo");
        const owned = yield* stack.deploy(Echo({ name }));
        expect(owned.ownsApp).toBe(true);
        expect(owned.appName).toEqual(name);
        expect(owned.url).toEqual(`https://${name}.fly.dev`);
        expect(yield* getText(owned.url!)).toEqual(ECHO_BODY);

        // Redeploying the same name keeps the Service and its App.
        const redeployed = yield* stack.deploy(Echo({ name }));
        expect(redeployed.machineId).toEqual(owned.machineId);

        // Out-of-band image drift on an unchanged code.hash repairs back to the
        // exact Alchemy image tag rather than keeping the drifted image.
        const app = yield* machines.getApp({ app_name: name });
        expect(app.internal_numeric_id).toEqual(expect.any(Number));
        const expectedImage = `registry.fly.io/${name}:code-${owned.code.hash}-${app.internal_numeric_id}`;
        const beforeDrift = yield* machines.getMachine({
          app_name: name,
          machine_id: owned.machineId,
        });
        expect(beforeDrift.config?.image).toEqual(expectedImage);
        yield* machines.updateMachine({
          app_name: name,
          machine_id: owned.machineId,
          config: {
            ...beforeDrift.config,
            image:
              "docker-hub-mirror.fly.io/library/nginx@sha256:7396be67b6f53012a5cf955fa9040619294c25ccacf11e22af5de1b572fc756e",
          },
        });
        const drifted = yield* machines
          .getMachine({ app_name: name, machine_id: owned.machineId })
          .pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              times: 10,
              until: (machine) =>
                machine.state === "started" && machine.image_ref?.registry !== "registry.fly.io",
            }),
          );
        expect(drifted.image_ref?.registry).not.toEqual("registry.fly.io");

        const repaired = yield* Drift.repair({ name: stack.name, stage: stack.stage }).pipe(
          Effect.provide(stack.state),
        );
        expect(repaired.resources.Echo?.action).toBe("repaired");
        const afterRepair = yield* machines.getMachine({
          app_name: name,
          machine_id: owned.machineId,
        });
        expect(afterRepair.config?.image).toEqual(expectedImage);
        expect(yield* getText(owned.url!)).toEqual(ECHO_BODY);

        yield* stack.destroy();
        expect(yield* appGone(name)).toBe(true);
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags: ownedTags, timeout: 300_000 },
  );

  test.provider(
    "a token restricted to its App deploys a Service into it",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const site = Effect.gen(function* () {
          const app = yield* Fly.App("RestrictedSite");
          yield* Fly.IpAssignment("RestrictedShared", { app, type: "shared_v4" });
          return app;
        });
        const app = yield* stack.deploy(site);

        // The org token, narrowed offline to this App as `fly tokens attenuate` would.
        const { apiKey, apiBaseUrl } = yield* yield* Credentials;
        const { internal_numeric_id } = yield* machines.getApp({ app_name: app.appName });
        const restricted = Option.getOrThrow(
          yield* attenuate(apiKey, [
            { type: "Apps", apps: new Map([[internal_numeric_id!, ACTION_ALL]]) },
          ]),
        );
        const restrictedCredentials = Effect.succeed({ apiKey: restricted, apiBaseUrl });

        // Fly refuses such a token an App deploy token, so the image push can't need one.
        const minted = yield* machines
          .createAppDeployToken({ app_name: app.appName })
          .pipe(Effect.provideService(Credentials, restrictedCredentials), Effect.flip);
        expect(minted._tag).toEqual("Unauthorized");

        // Fly won't let a token restricted to Apps manage the org's remote
        // builders, so the image builds locally.
        const deployer = scratchStack(
          {
            providers: Layer.succeed(Credentials, restrictedCredentials).pipe(
              Layer.provideMerge(Fly.providers()),
            ),
            stage: stack.stage,
          },
          "a token restricted to its App deploys a Service into it",
          "test/Fly/Service.test.ts",
        );
        expect(deployer.name).toEqual(stack.name);
        const echo = yield* deployer.deploy(
          Effect.gen(function* () {
            return yield* Echo({ app: yield* site, build: { remote: false } }, "RestrictedEcho");
          }),
        );
        expect(echo.appName).toEqual(app.appName);
        expect(yield* getText(echo.url!)).toEqual(ECHO_BODY);

        yield* stack.destroy();
        expect(yield* appGone(app.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 300_000 },
  );

  test.provider(
    "a private Service answers over Flycast and turning it public keeps its App",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deploy = (isPublic: boolean) =>
          stack.deploy(
            Effect.gen(function* () {
              const client = yield* Fly.App("EchoCallerSite");
              const caller = yield* Fly.Machine("Caller", {
                app: client,
                ...nginx,
              });
              const echo = yield* Echo({ public: isPublic });
              return { caller, echo };
            }),
          );

        const hidden = yield* deploy(false);
        expect(hidden.echo.ownsApp).toBe(true);
        expect(hidden.echo.url).toBeUndefined();
        expect(hidden.echo.privateUrl).toEqual(`http://${hidden.echo.appName}.flycast`);
        expect(hidden.echo.endpoints).toEqual([
          {
            host: `${hidden.echo.appName}.flycast`,
            port: 80,
            internalPort: 3000,
            protocol: "tcp",
            handlers: ["http"],
            url: `http://${hidden.echo.appName}.flycast`,
          },
        ]);
        expect(yield* addressKinds(hidden.echo.appName)).toEqual(["flycast"]);
        expect(yield* fetchFrom(hidden.caller, hidden.echo.privateUrl!, ECHO_BODY)).toContain(
          ECHO_BODY,
        );

        const shown = yield* deploy(true);
        expect(shown.echo.appName).toEqual(hidden.echo.appName);
        expect(shown.echo.url).toEqual(`https://${shown.echo.appName}.fly.dev`);
        expect(yield* addressKinds(shown.echo.appName)).toEqual(["flycast", "shared_v4", "v6"]);
        expect(yield* getText(shown.echo.url!)).toEqual(ECHO_BODY);

        const hiddenAgain = yield* deploy(false);
        expect(hiddenAgain.echo.appName).toEqual(hidden.echo.appName);
        expect(hiddenAgain.echo.url).toBeUndefined();
        expect(yield* addressKinds(hiddenAgain.echo.appName)).toEqual(["flycast"]);

        yield* stack.destroy();
        expect(yield* appGone(hidden.echo.appName)).toBe(true);
        expect(yield* appGone(hidden.caller.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 400_000 },
  );

  test.provider(
    "public or network on a Service in a shared App is rejected before anything is created",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("EchoInvalidSite"));
        for (const invalid of [{ public: false }, { network: "any-network" }]) {
          const failed = yield* stack
            .deploy(
              Effect.gen(function* () {
                const site = yield* Fly.App("EchoInvalidSite");
                return yield* Echo({ app: site, ...invalid });
              }),
            )
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "Fly.InvalidServiceProps" });
        }
        expect(yield* machines.listMachines({ app_name: app.appName })).toEqual([]);
        yield* stack.destroy();
        expect(yield* appGone(app.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 120_000 },
  );

  test.provider(
    "Services on the stack network reach each other and nothing else reaches them",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const users = yield* SecureUsers;
            const gateway = yield* SecureGateway;
            const outside = yield* Fly.App("OutsideSite");
            const outsider = yield* Fly.Machine("Outsider", {
              app: outside,
              ...nginx,
            });
            return {
              users,
              gateway,
              outsider,
              network: yield* Fly.stackNetwork,
            };
          }),
        );
        const { users, gateway, outsider, network } = deployed;
        expect(users.network).toEqual(network);
        expect(gateway.network).toEqual(network);
        expect(users.url).toBeUndefined();
        expect(users.privateUrl).toEqual(`http://${users.appName}.flycast`);
        for (const appName of [users.appName, gateway.appName]) {
          const app = yield* machines.getApp({ app_name: appName });
          expect(app.network).toEqual(network);
        }
        const flycast = (yield* machines.listAppIPAssignments({
          app_name: users.appName,
        })).ips;
        expect(flycast?.map((ip) => ip.network?.name)).toEqual([network]);

        // The public gateway reaches the private Service over the stack network.
        expect(yield* getText(gateway.url!)).toEqual(SECURE_USERS_BODY);

        // An App on the default network cannot resolve either private name.
        for (const url of [users.privateUrl!, `http://${users.appName}.internal:3000`]) {
          const response = yield* fetchOnce(outsider, url);
          expect(response).not.toContain(SECURE_USERS_BODY);
          expect(response).toContain("bad address");
        }

        yield* stack.destroy();
        for (const appName of [users.appName, gateway.appName, outsider.appName])
          expect(yield* appGone(appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 400_000 },
  );

  test.provider(
    "Services in one App publish separate ports and each url reaches its own Service",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const site = yield* Fly.App("PortsSite");
            yield* Fly.IpAssignment("PortsV4", { app: site, type: "shared_v4" });
            const api = yield* Echo(
              {
                app: site,
                env: { ECHO_BODY: "api" },
                services: [
                  {
                    protocol: "tcp",
                    internalPort: 3000,
                    autostop: "off",
                    ports: [
                      { port: 80, handlers: ["http"], forceHttps: true },
                      { port: 443, handlers: ["tls", "http"] },
                    ],
                  },
                ],
              },
              "PortsApi",
            );
            const admin = yield* Echo(
              {
                app: site,
                env: { ECHO_BODY: "admin" },
                // The API already uses the default binding port.
                bindingPort: 7781,
                services: [
                  {
                    protocol: "tcp",
                    internalPort: 3000,
                    autostop: "off",
                    ports: [{ port: 8443, handlers: ["tls", "http"] }],
                  },
                  {
                    protocol: "tcp",
                    internalPort: 3000,
                    autostop: "off",
                    ports: [{ port: 7000 }],
                  },
                ],
              },
              "PortsAdmin",
            );
            return { api, admin };
          }),
        );
        const { api, admin } = deployed;
        const host = `${api.appName}.fly.dev`;
        expect(admin.appName).toEqual(api.appName);
        expect(api.url).toEqual(`https://${host}`);
        expect(admin.url).toEqual(`https://${host}:8443`);
        expect(api.privateUrl).toEqual(`http://${api.appName}.flycast:7780`);
        expect(admin.privateUrl).toEqual(`http://${api.appName}.flycast:7781`);
        expect(admin.endpoints).toEqual([
          {
            host,
            port: 8443,
            internalPort: 3000,
            protocol: "tcp",
            handlers: ["tls", "http"],
            url: `https://${host}:8443`,
          },
          {
            host,
            port: 7000,
            internalPort: 3000,
            protocol: "tcp",
            handlers: [],
            url: undefined,
          },
        ]);
        // TLS on a non-standard port is served over the shared IPv4.
        expect(yield* getText(api.url!)).toEqual("api");
        expect(yield* getText(admin.url!)).toEqual("admin");

        yield* stack.destroy();
        expect(yield* appGone(api.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 400_000 },
  );

  /** POST to an RPC path from inside a Machine, printing the status line. */
  const postRpc = (caller: { appName: string; machineId: string }, url: string) =>
    machines
      .execMachine({
        app_name: caller.appName,
        machine_id: caller.machineId,
        command: [
          "sh",
          "-c",
          `wget -S -qO- -T 5 --post-data='[]' ${url}/__rpc__/listUsers 2>&1 || true`,
        ],
        timeout: 15,
      })
      .pipe(Effect.map((result) => result.stdout ?? ""));

  test.provider(
    "bound Services call methods, stream, fetch, and a published endpoint",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const users = yield* RpcUsers;
            const orders = yield* RpcOrders;
            const gateway = yield* RpcGateway;
            const network = yield* Fly.stackNetwork;
            // On the stack network, but binds nothing.
            const snoopApp = yield* Fly.App("SnoopSite", { network });
            const snoop = yield* Fly.Machine("Snoop", {
              app: snoopApp,
              ...nginx,
            });
            return { users, orders, gateway, snoop };
          }),
        );
        const { users, orders, gateway, snoop } = deployed;
        const base = gateway.url!;
        expect(users.url).toBeUndefined();
        expect(users.privateUrl).toEqual(`http://${users.appName}.flycast`);
        expect(orders.privateUrl).toEqual(`http://${orders.appName}.flycast`);
        expect(gateway.privateUrl).toEqual(`http://${gateway.appName}.flycast:7780`);

        // A method call returns a typed result.
        expect(JSON.parse(yield* getText(`${base}/users`))).toEqual(USERS);
        // A private Service calls another through its own binding.
        expect(JSON.parse(yield* getText(`${base}/orders`))).toEqual(
          ORDERS.map((order) => ({
            ...order,
            user: USERS.find((user) => user.id === order.userId),
          })),
        );
        // A streamed method delivers every element.
        expect(JSON.parse(yield* getText(`${base}/stream`))).toEqual(USERS);
        // `fetch` reaches the Service's HTTP routes on its private address.
        expect(yield* getText(`${base}/http`)).toEqual("users-http 80 /hello");
        // `bindEndpoint` reaches the admin port.
        expect(yield* getText(`${base}/admin`)).toEqual(
          `${users.appName}.flycast:9000 users-http 9000 /stats`,
        );

        // The Service answers methods only for the Apps that bind it, and
        // holds no key for them.
        const usersMachine = yield* machines.getMachine({
          app_name: users.appName,
          machine_id: users.machineId,
        });
        const usersEnv = usersMachine.config?.env ?? {};
        expect(usersEnv.ALCHEMY_FLY_RPC_CALLERS?.split(",").sort()).toEqual(
          [gateway.appName, orders.appName].sort(),
        );
        expect(Object.keys(usersEnv).filter((key) => key.includes("TOKEN"))).toEqual([]);

        // Same network, valid Fly-Src, no binding: the method is refused.
        const snooped = yield* postRpc(snoop, users.privateUrl!);
        expect(snooped).toContain("401");
        expect(snooped).not.toContain("Ada");

        // A public request never passes the Fly-Src check.
        const publicCall = yield* HttpClient.post(`${base}/__rpc__/listUsers`).pipe(
          Effect.map((response) => response.status),
        );
        expect(publicCall).toEqual(401);

        yield* stack.destroy();
        for (const appName of [users.appName, orders.appName, gateway.appName, snoop.appName])
          expect(yield* appGone(appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 600_000 },
  );

  test.provider(
    "binding a Service on another network fails before the caller is created",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const users = yield* stack.deploy(RpcUsers);
        const failed = yield* stack
          .deploy(
            Effect.gen(function* () {
              yield* RpcUsers;
              return yield* RpcStranger;
            }),
          )
          .pipe(Effect.flip);
        expect(failed).toMatchObject({
          _tag: "Fly.ServiceUnreachable",
          target: "RpcUsers",
          network: undefined,
          targetNetwork: users.network,
        });
        yield* stack.destroy();
        expect(yield* appGone(users.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 400_000 },
  );

  test.provider(
    "two Services that bind each other deploy and call each other",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const ping = yield* Ping;
            const pong = yield* Pong;
            return { ping, pong };
          }).pipe(Effect.provide(Layer.mergeAll(PingLive, PongLive))),
        );
        expect(yield* getText(deployed.ping.url!)).toEqual("ping hears pong");
        expect(yield* getText(deployed.pong.url!)).toEqual("pong hears ping");
        yield* stack.destroy();
        expect(yield* appGone(deployed.ping.appName)).toBe(true);
        expect(yield* appGone(deployed.pong.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 600_000 },
  );

  test.provider(
    "a cyclic Service refuses to adopt a colliding foreign App and preserves its public IP",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const orgSlug = yield* resolveOrgSlug();
        const foreignName = testName("fly-svc-foreign");
        const peerName = testName("fly-svc-peer");

        yield* machines.createApp({
          name: foreignName,
          org_slug: orgSlug,
        });

        yield* Effect.gen(function* () {
          yield* machines.createAppIPAssignment({
            app_name: foreignName,
            type: "shared_v4",
          });
          expect(yield* addressKinds(foreignName)).toContain("shared_v4");

          const foreignPingLive = Ping.make(
            {
              main: new URL("./fixtures/rpc-ping.ts", import.meta.url).href,
              name: foreignName,
              public: false,
              region: "iad",
              guest: { cpuKind: "shared", cpus: 1, memoryMb: 256 },
            },
            Effect.gen(function* () {
              yield* Fly.bindService(Pong);
              return { name: () => Effect.succeed("ping") };
            }),
          );
          const foreignPongLive = Pong.make(
            {
              main: new URL("./fixtures/rpc-pong.ts", import.meta.url).href,
              name: peerName,
              region: "iad",
              guest: { cpuKind: "shared", cpus: 1, memoryMb: 256 },
            },
            Effect.gen(function* () {
              yield* Fly.bindService(Ping);
              return { name: () => Effect.succeed("pong") };
            }),
          );

          const failed = yield* stack
            .deploy(
              Effect.gen(function* () {
                const ping = yield* Ping;
                const pong = yield* Pong;
                return { ping, pong };
              }).pipe(Effect.provide(Layer.mergeAll(foreignPingLive, foreignPongLive))),
            )
            .pipe(Effect.flip);
          expect(failed._tag).toBe("OwnedBySomeoneElse");

          // Precreate must never have stripped the foreign App's public IP.
          expect(yield* addressKinds(foreignName)).toContain("shared_v4");

          yield* stack.destroy();
          expect(yield* appGone(peerName)).toBe(true);
        }).pipe(
          Effect.ensuring(
            Effect.all(
              [
                stack.destroy().pipe(Effect.ignore),
                machines.deleteApp({ app_name: foreignName, force: true }).pipe(
                  Effect.catchTag("NotFound", () => Effect.void),
                  Effect.ignore,
                ),
              ],
              { discard: true },
            ),
          ),
        );
        expect(yield* appGone(foreignName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 180_000 },
  );

  test.provider(
    "Services on the same port in one App are rejected before any Machine exists",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const program = (second: Partial<Parameters<typeof Echo>[0]>) =>
          Effect.gen(function* () {
            const site = yield* Fly.App("ConflictSite");
            const first = yield* Echo({ app: site }, "ConflictFirst");
            const other = yield* Echo({ app: site, ...second }, "ConflictSecond");
            return { site, first, other };
          });
        const machinesIn = (appName: string) =>
          machines
            .listMachines({ app_name: appName })
            .pipe(
              Effect.map((listed) => listed.filter((machine) => machine.state !== "destroyed")),
            );

        // Two new Services on the same default ports in one deploy.
        const both = yield* stack.deploy(program({})).pipe(Effect.flip);
        expect(both).toMatchObject({
          _tag: "Fly.ServicePortConflict",
          port: 80,
        });

        // One deployed Service, then a second one on its ports.
        const first = yield* stack.deploy(
          Effect.gen(function* () {
            const site = yield* Fly.App("ConflictSite");
            return yield* Echo({ app: site }, "ConflictFirst");
          }),
        );
        expect(yield* machinesIn(first.appName)).toHaveLength(1);
        const added = yield* stack.deploy(program({})).pipe(Effect.flip);
        expect(added).toMatchObject({ _tag: "Fly.ServicePortConflict" });
        expect(yield* machinesIn(first.appName)).toHaveLength(1);

        // Distinct ports deploy.
        const fixed = yield* stack.deploy(
          program({
            services: [
              {
                protocol: "tcp",
                internalPort: 3000,
                autostop: "off",
                ports: [{ port: 8443, handlers: ["tls", "http"] }],
              },
            ],
            bindingPort: 7781,
          }),
        );
        expect(yield* machinesIn(fixed.site.appName)).toHaveLength(2);
        yield* stack.destroy();
        expect(yield* appGone(fixed.site.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 600_000 },
  );

  /** Region of every running Machine in an App, sorted. */
  const machineRegions = (appName: string) =>
    machines.listMachines({ app_name: appName }).pipe(
      Effect.map((listed) =>
        listed
          .filter((machine) => machine.state !== "destroyed")
          .map((machine) => machine.region ?? "")
          .sort(),
      ),
    );

  const machineIdsIn = (appName: string, region: string) =>
    machines.listMachines({ app_name: appName }).pipe(
      Effect.map((listed) =>
        listed
          .filter((machine) => machine.state !== "destroyed" && machine.region === region)
          .map((machine) => machine.id ?? "")
          .sort(),
      ),
    );

  test.provider(
    "a Service runs in several regions and adds, scales, and drops regions in place",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deploy = (options: Parameters<typeof Echo>[0]) =>
          stack.deploy(Echo(options, "Regional"));

        const two = yield* deploy({ region: ["iad", "lhr"] });
        expect(two.region).toEqual("iad");
        expect(two.regions).toEqual(["iad", "lhr"]);
        expect(two.count).toEqual(1);
        expect(yield* machineRegions(two.appName)).toEqual(["iad", "lhr"]);
        expect(yield* getText(two.url!)).toEqual(ECHO_BODY);
        const iad = yield* machineIdsIn(two.appName, "iad");
        const lhr = yield* machineIdsIn(two.appName, "lhr");

        // Adding a region keeps the App and the existing Machines.
        const three = yield* deploy({ region: ["iad", "lhr", "sin"] });
        expect(three.appName).toEqual(two.appName);
        expect(three.regions).toEqual(["iad", "lhr", "sin"]);
        expect(yield* machineRegions(three.appName)).toEqual(["iad", "lhr", "sin"]);
        expect(yield* machineIdsIn(three.appName, "iad")).toEqual(iad);
        expect(yield* machineIdsIn(three.appName, "lhr")).toEqual(lhr);

        // `count` is per region.
        const scaled = yield* deploy({ region: ["iad", "lhr", "sin"], count: 2 });
        expect(scaled.count).toEqual(2);
        expect(scaled.machineIds).toHaveLength(6);
        expect(yield* machineRegions(scaled.appName)).toEqual([
          "iad",
          "iad",
          "lhr",
          "lhr",
          "sin",
          "sin",
        ]);

        // Dropping a region deletes its Machines and keeps the hostname.
        const dropped = yield* deploy({ region: ["iad", "sin"], count: 2 });
        expect(dropped.appName).toEqual(two.appName);
        expect(dropped.url).toEqual(two.url);
        expect(yield* machineRegions(dropped.appName)).toEqual(["iad", "iad", "sin", "sin"]);
        expect(yield* getText(dropped.url!)).toEqual(ECHO_BODY);

        // A single region string still works.
        const single = yield* deploy({ region: "sin" });
        expect(single.regions).toEqual(["sin"]);
        expect(yield* machineRegions(single.appName)).toEqual(["sin"]);

        yield* stack.destroy();
        expect(yield* appGone(two.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 600_000 },
  );

  test.provider(
    "a multi-region Service mounts a Volume in each Machine's region",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const api = yield* stack.deploy(RegionalApi);
        expect(api.regions).toEqual(["iad", "lhr"]);
        expect(["iad", "lhr"]).toContain(yield* getText(api.url!));
        const volumes = yield* machines.listVolumes({ app_name: api.appName });
        const live = (yield* machines.listMachines({
          app_name: api.appName,
        })).filter((machine) => machine.state !== "destroyed");
        expect(volumes.map((volume) => volume.region).sort()).toEqual(["iad", "lhr"]);
        for (const volume of volumes) {
          const attached = live.find((machine) => machine.id === volume.attached_machine_id);
          expect(attached?.region).toEqual(volume.region);
        }
        yield* stack.destroy();
        expect(yield* appGone(api.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 400_000 },
  );

  test.provider(
    "moving a Service with MountVolume between regions launches the replacement before retiring the old Machine and deletes the old volume",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const activeVolumes = (appName: string) =>
          machines
            .listVolumes({ app_name: appName })
            .pipe(
              Effect.map((volumes) =>
                volumes.filter(
                  (volume) =>
                    volume.state !== "destroyed" &&
                    volume.state !== "pending_destroy" &&
                    volume.state !== "scheduled_for_destruction",
                ),
              ),
            );

        const eventTimestamp = (
          appName: string,
          machineId: string,
          pick: "first" | "last",
          predicate: (event: machines.MachineEvent) => boolean,
        ) =>
          machines.listMachineEvents({ app_name: appName, machine_id: machineId }).pipe(
            Effect.map((events) => {
              const stamps = events
                .filter(predicate)
                .map((event) => event.timestamp)
                .filter((stamp): stamp is number => typeof stamp === "number");
              if (stamps.length === 0) return undefined;
              return pick === "first" ? Math.min(...stamps) : Math.max(...stamps);
            }),
          );

        const service = (region: Fly.Region | Array<Fly.Region>, body: string) =>
          Fly.Service(
            "MoveVolumeSvc",
            {
              main: new URL("./fixtures/echo-server.ts", import.meta.url).href,
              isExternal: true,
              port: 3000,
              region,
              env: { ECHO_BODY: body },
              guest: { cpuKind: "shared", cpus: 1, memoryMb: 256 },
            },
            Effect.gen(function* () {
              yield* Fly.MountVolume({ path: "/data", sizeGb: 1 });
              return {};
            }).pipe(Effect.provide(Fly.MountVolumeLive)),
          );
        const deploy = (region: Fly.Region | Array<Fly.Region>, body: string) =>
          stack.deploy(service(region, body));

        const first = yield* deploy("fra", "fra-v1");
        expect(first.regions).toEqual(["fra"]);
        const firstVolumeId = first.mounts[0]!.volumeId;
        const firstBody = yield* getText(first.url!);
        expect(firstBody).toEqual("fra-v1");

        // The plan names the Volume the move deletes.
        const movePlan = yield* stack.plan(service("iad", "iad-v2"));
        expect(movePlan.resources.MoveVolumeSvc?.action).toEqual("update");
        expect(
          (movePlan.resources.MoveVolumeSvc as { deletes?: unknown } | undefined)?.deletes,
        ).toEqual([{ name: "/data volume in fra", type: "Fly.Volume" }]);

        // Single-replica move: new Machine & volume in iad launch before old fra Machine retires.
        const moved = yield* deploy("iad", "iad-v2");
        expect(moved.appName).toEqual(first.appName);
        expect(moved.regions).toEqual(["iad"]);
        expect(moved.machineId).not.toEqual(first.machineId);
        const secondVolumeId = moved.mounts[0]!.volumeId;
        expect(secondVolumeId).not.toEqual(firstVolumeId);
        const movedBody = yield* getText(moved.url!);
        expect(movedBody).toEqual("iad-v2");

        const iadStarted = yield* eventTimestamp(
          moved.appName,
          moved.machineId,
          "first",
          (event) => event.type === "start" || event.status === "started",
        );
        const fraStopped = yield* eventTimestamp(
          moved.appName,
          first.machineId,
          "last",
          (event) => event.type === "stop" || event.status === "stopping",
        );
        expect(iadStarted).toBeDefined();
        expect(fraStopped).toBeDefined();
        expect(iadStarted!).toBeLessThanOrEqual(fraStopped!);

        const firstVolGone = yield* waitUntilVolumeGone(moved.appName, firstVolumeId);
        expect(firstVolGone).toEqual("gone");
        const volsAfterMove = yield* activeVolumes(moved.appName);
        expect(volsAfterMove.map((volume) => volume.id)).toEqual([secondVolumeId]);
        expect(volsAfterMove[0]?.region).toEqual("iad");

        // Multi-region first-slot removal: lhr shifts from slot 1 to slot 0 with
        // its Machine and Volume intact while fra launches before iad retires.
        const twoRegions = yield* deploy(["iad", "lhr"], "two-v3");
        expect(twoRegions.regions).toEqual(["iad", "lhr"]);
        const iadReplica = twoRegions.replicas.find((replica) => replica.region === "iad")!;
        const lhrReplica = twoRegions.replicas.find((replica) => replica.region === "lhr")!;
        expect(iadReplica.machineId).toEqual(moved.machineId);
        expect(iadReplica.mounts[0]!.volumeId).toEqual(secondVolumeId);
        const lhrVolumeId = lhrReplica.mounts[0]!.volumeId;

        const shiftPlan = yield* stack.plan(service(["lhr", "fra"], "shift-v4"));
        expect(
          (shiftPlan.resources.MoveVolumeSvc as { deletes?: unknown } | undefined)?.deletes,
        ).toEqual([{ name: "/data volume in iad", type: "Fly.Volume" }]);
        const shifted = yield* deploy(["lhr", "fra"], "shift-v4");
        expect(shifted.regions).toEqual(["lhr", "fra"]);
        const keptLhr = shifted.replicas.find((replica) => replica.region === "lhr")!;
        const newFra = shifted.replicas.find((replica) => replica.region === "fra")!;
        expect(keptLhr.machineId).toEqual(lhrReplica.machineId);
        expect(keptLhr.mounts[0]!.volumeId).toEqual(lhrVolumeId);

        const fraStarted = yield* eventTimestamp(
          shifted.appName,
          newFra.machineId,
          "first",
          (event) => event.type === "start" || event.status === "started",
        );
        const iadStopped = yield* eventTimestamp(
          shifted.appName,
          iadReplica.machineId,
          "last",
          (event) => event.type === "stop" || event.status === "stopping",
        );
        expect(fraStarted).toBeDefined();
        expect(iadStopped).toBeDefined();
        expect(fraStarted!).toBeLessThanOrEqual(iadStopped!);

        const iadVolGone = yield* waitUntilVolumeGone(shifted.appName, secondVolumeId);
        expect(iadVolGone).toEqual("gone");
        const volsAfterShift = yield* activeVolumes(shifted.appName);
        expect(volsAfterShift.map((volume) => volume.region).sort()).toEqual(["fra", "lhr"]);
        expect(volsAfterShift.map((volume) => volume.id).sort()).toEqual(
          [lhrVolumeId, newFra.mounts[0]!.volumeId].sort(),
        );
        const shiftedBody = yield* getText(shifted.url!);
        expect(shiftedBody).toEqual("shift-v4");

        yield* stack.destroy();
        const destroyed = yield* appGone(first.appName);
        expect(destroyed).toBe(true);
      }).pipe(logLevel),
    { tags: [...ownedTags, "provider:fly:volume"], timeout: 600_000 },
  );

  test.provider(
    "a blue/green Service replaces its generation in every region",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deploy = (body: string) =>
          stack.deploy(
            Echo(
              {
                region: ["iad", "lhr"],
                env: { ECHO_BODY: body },
                deploy: { strategy: "bluegreen", healthTimeout: "60 seconds" },
              },
              "RegionalBlueGreen",
            ),
          );
        const first = yield* deploy("one");
        expect(yield* machineRegions(first.appName)).toEqual(["iad", "lhr"]);
        const second = yield* deploy("two");
        expect(second.appName).toEqual(first.appName);
        expect(second.machineIds.some((id) => first.machineIds.includes(id))).toBe(false);
        expect(yield* machineRegions(second.appName)).toEqual(["iad", "lhr"]);
        expect(yield* getText(second.url!)).toEqual("two");
        yield* stack.destroy();
        expect(yield* appGone(first.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 500_000 },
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
              // fly.dev routes only once the App has a public address.
              yield* Fly.IpAssignment("TracedShared", {
                app: yield* TracedSite,
                type: "shared_v4",
              });
              return yield* TracedApi;
            }),
          )
          .pipe(withCollectorUrl(collector.url!));

        expect(yield* doWork(api.url!, "fly")).toBe("did work fly");
        const traces = yield* waitForWorkSpan(collector.url!, "fly");
        expect(traces).toContain("work:fly");
        expect(traces).toContain("fly-service-e2e");

        yield* stack.destroy();
        expect(yield* appGone(api.appName)).toBe(true);
      }).pipe(logLevel),
    {
      tags: [...ownedTags, "provider:cloudflare", "provider:cloudflare:worker"],
      timeout: 300_000,
    },
  );

  test.provider(
    "bound Config values are App secrets, not Machine env",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const ambient = yield* ConfigProvider.ConfigProvider;
        const deploy = (config: Record<string, string>) =>
          stack
            .deploy(
              Effect.gen(function* () {
                return yield* BoundSecretsApi;
              }),
            )
            .pipe(
              Effect.provideService(
                ConfigProvider.ConfigProvider,
                ConfigProvider.orElse(ConfigProvider.fromUnknown(config), ambient),
              ),
            );
        const client = yield* HttpClient.HttpClient;
        const readSecret = (url: string | undefined, expected: string) =>
          client.get(`${url}/secret`).pipe(
            Effect.flatMap((response) => response.json),
            Effect.map((body) => (body as { secret: string }).secret),
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: (secret) => secret === expected,
              times: 15,
            }),
          );
        const secretsOf = (appName: string) =>
          machines
            .listSecrets({ app_name: appName, show_secrets: false })
            .pipe(Effect.map((listed) => (listed.secrets ?? []).map((secret) => secret.name)));
        const updatedAtOf = (appName: string, name: string) =>
          machines
            .listSecrets({ app_name: appName, show_secrets: false })
            .pipe(
              Effect.map(
                (listed) =>
                  (listed.secrets ?? []).find((secret) => secret.name === name)?.updated_at,
              ),
            );
        const machineOf = (appName: string, machineId: string) =>
          machines.getMachine({ app_name: appName, machine_id: machineId });

        // A bound value lands in the App vault under a name scoped to the
        // Service; the Machine maps it back to the env var the program reads.
        const first = yield* deploy({ BOUND_SECRETS_MODE: "on", BOUND_SECRET: "value-one" });
        const appName = first.appName;
        expect(Object.keys(first.secrets ?? {}).sort()).toEqual([
          "BOUND_SECRET",
          "BOUND_SECRETS_MODE",
        ]);
        const scoped = first.secrets!.BOUND_SECRET!.name;
        expect(scoped).toMatch(/^ALCHEMY_[0-9A-F]{8}_BOUND_SECRET$/);
        expect(first.secretsVersion).toEqual(expect.any(Number));
        const vault = yield* secretsOf(appName);
        expect(vault).toEqual(
          expect.arrayContaining([scoped, first.secrets!.BOUND_SECRETS_MODE!.name]),
        );
        expect(vault).not.toContain("BOUND_SECRET");
        const created = yield* machineOf(appName, first.machineId);
        expect(created.config?.env?.BOUND_SECRET).toBeUndefined();
        expect(created.config?.env?.BOUND_SECRETS_MODE).toBeUndefined();
        expect(created.config?.env?.PLAIN_VALUE).toEqual("plain");
        expect(created.config?.processes?.[0]?.secrets).toEqual(
          expect.arrayContaining([{ env_var: "BOUND_SECRET", name: scoped }]),
        );
        expect(yield* readSecret(first.url, "value-one")).toEqual("value-one");

        // An unchanged value writes nothing and leaves the Machine running.
        const same = yield* deploy({ BOUND_SECRETS_MODE: "on", BOUND_SECRET: "value-one" });
        expect(same.secretsVersion).toEqual(first.secretsVersion);
        expect(same.machineIds).toEqual(first.machineIds);
        expect((yield* machineOf(appName, same.machineId)).instance_id).toEqual(
          created.instance_id,
        );

        // A changed value raises the secrets version and rolls the Machine;
        // its unchanged neighbour is matched by digest and not rewritten.
        const modeName = first.secrets!.BOUND_SECRETS_MODE!.name;
        const modeUpdatedAt = yield* updatedAtOf(appName, modeName);
        const changed = yield* deploy({ BOUND_SECRETS_MODE: "on", BOUND_SECRET: "value-two" });
        expect(changed.secretsVersion).toBeGreaterThan(first.secretsVersion!);
        expect(yield* updatedAtOf(appName, modeName)).toEqual(modeUpdatedAt);
        expect(yield* readSecret(changed.url, "value-two")).toEqual("value-two");

        // A secret the Service did not write survives; an unbound one is deleted.
        yield* machines.updateSecrets({
          app_name: appName,
          values: { FOREIGN_SECRET: Redacted.make("keep") },
        });
        const removed = yield* deploy({ BOUND_SECRETS_MODE: "off" });
        expect(Object.keys(removed.secrets ?? {})).toEqual(["BOUND_SECRETS_MODE"]);
        const remaining = yield* secretsOf(appName);
        expect(remaining).not.toContain(scoped);
        expect(remaining).toContain("FOREIGN_SECRET");
        expect(yield* readSecret(removed.url, "unset")).toEqual("unset");

        // The Machine still sees the App's other secrets under their own names.
        expect((yield* machineOf(appName, removed.machineId)).config?.processes?.[0]).toEqual(
          expect.objectContaining({
            ignore_app_secrets: true,
            secrets: expect.arrayContaining([
              expect.objectContaining({ env_var: "FOREIGN_SECRET" }),
            ]),
          }),
        );

        // An App secret with a bound env var's name stays in the App, and
        // the Machine sees the bound value.
        yield* machines.updateSecrets({
          app_name: appName,
          values: { BOUND_SECRET: Redacted.make("someone-else") },
        });
        const shadowed = yield* deploy({
          BOUND_SECRETS_MODE: "on",
          BOUND_SECRET: "value-three",
        });
        expect(yield* readSecret(shadowed.url, "value-three")).toEqual("value-three");
        expect(yield* secretsOf(appName)).toContain("BOUND_SECRET");

        yield* stack.destroy();
        expect(yield* appGone(appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 300_000 },
  );

  test.provider(
    "Redacted env values on a shared-App Service become scoped App secrets and clean up on removal",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const site = yield* Fly.App("SharedSecretSite", {
              enableSubdomains: true,
            });
            const ip = yield* Fly.IpAssignment("SharedSecretIp", {
              app: site,
              type: "shared_v4",
            });
            const api = yield* Echo(
              {
                app: site,
                env: {
                  ECHO_BODY: Redacted.make("shared-app-secret-v1"),
                  PLAIN_FLAG: "visible",
                },
              },
              "SharedSecretApi",
            );
            // A sibling with no secrets of its own must not see the scoped one.
            const sibling = yield* Echo(
              {
                app: site,
                env: { PLAIN_FLAG: "sibling" },
                // The API already uses port 80 and the default binding port.
                bindingPort: 7781,
                services: [
                  {
                    protocol: "tcp",
                    internalPort: 3000,
                    autostop: "off",
                    ports: [{ port: 8443, handlers: ["tls", "http"] }],
                  },
                ],
              },
              "SiblingApi",
            );
            return { site, ip, api, sibling };
          }),
        );

        expect(deployed.api.ownsApp).toBe(false);
        const scoped = deployed.api.secrets?.ECHO_BODY?.name;
        expect(scoped).toMatch(/^ALCHEMY_[0-9A-F]{8}_ECHO_BODY$/);

        const listed = yield* machines.listSecrets({
          app_name: deployed.site.appName,
          show_secrets: false,
        });
        expect((listed.secrets ?? []).map((secret) => secret.name)).toContain(scoped);

        const liveMachine = yield* machines.getMachine({
          app_name: deployed.site.appName,
          machine_id: deployed.api.machineId,
        });
        expect(liveMachine.config?.env?.ECHO_BODY).toBeUndefined();
        expect(liveMachine.config?.env?.PLAIN_FLAG).toEqual("visible");
        expect(liveMachine.config?.processes?.[0]).toEqual(
          expect.objectContaining({
            ignore_app_secrets: true,
            secrets: expect.arrayContaining([{ env_var: "ECHO_BODY", name: scoped }]),
          }),
        );
        expect(yield* getText(deployed.api.url!)).toEqual("shared-app-secret-v1");

        const siblingMachine = yield* machines.getMachine({
          app_name: deployed.site.appName,
          machine_id: deployed.sibling.machineId,
        });
        expect(siblingMachine.config?.processes?.[0]?.ignore_app_secrets).toBe(true);
        expect(
          (siblingMachine.config?.processes?.[0]?.secrets ?? []).map((secret) => secret.name),
        ).not.toContain(scoped);

        // Removing the Service from the shared App deletes its scoped App
        // secret while leaving the shared App intact.
        yield* stack.deploy(
          Effect.gen(function* () {
            const site = yield* Fly.App("SharedSecretSite", {
              enableSubdomains: true,
            });
            const ip = yield* Fly.IpAssignment("SharedSecretIp", {
              app: site,
              type: "shared_v4",
            });
            return { site, ip };
          }),
        );

        const afterRemove = yield* machines.listSecrets({
          app_name: deployed.site.appName,
          show_secrets: false,
        });
        expect((afterRemove.secrets ?? []).map((secret) => secret.name)).not.toContain(scoped);

        yield* stack.destroy();
        expect(yield* appGone(deployed.site.appName)).toBe(true);
      }).pipe(logLevel),
    { tags: ownedTags, timeout: 300_000 },
  );

  test.provider(
    "SandboxGateway resolves its entry under a directory containing spaces",
    (stack) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "fly-sandbox-gateway-" });
          const spaceDir = path.join(tmp, "fly gateway space");
          const flyPkgDir = fileURLToPath(new URL("../../../fly", import.meta.url));
          const flySrcDir = path.join(flyPkgDir, "src");
          yield* fs.makeDirectory(spaceDir, { recursive: true });
          yield* fs.symlink(path.join(flyPkgDir, "node_modules"), path.join(tmp, "node_modules"));
          yield* fs.copy(
            path.join(flySrcDir, "SandboxGateway.ts"),
            path.join(spaceDir, "SandboxGateway.ts"),
          );
          yield* fs.copy(
            path.join(flySrcDir, "SandboxGatewayEntry.ts"),
            path.join(spaceDir, "SandboxGatewayEntry.ts"),
          );
          yield* fs.symlink(path.join(flySrcDir, "Service.ts"), path.join(spaceDir, "Service.ts"));

          const modUrl = pathToFileURL(path.join(spaceDir, "SandboxGateway.ts")).href;
          const loaded = (yield* Effect.tryPromise(() => import(modUrl))) as {
            SandboxGateway: typeof Fly.SandboxGateway;
          };

          const Box = Fly.Sprite(
            "Box",
            { main: import.meta.url },
            Effect.gen(function* () {
              yield* Gateway.Gateway;
              return {};
            }).pipe(Effect.provide(loaded.SandboxGateway())),
          );

          const plan = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Box;
            }),
          );

          const gatewayService = Object.values(plan.resources).find(
            (node) => node.resource.Type === "Fly.Service",
          );
          const main = (gatewayService?.resource.Props as { main?: string } | undefined)?.main;
          expect(main).toEqual(expect.any(String));
          const resolved = yield* resolveMainPath(main ?? "");
          const expected = yield* fs.realPath(path.join(spaceDir, "SandboxGatewayEntry.ts"));
          expect(resolved).toEqual(expected);
        }),
      ).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:service", "provider:fly:sprite", "live"],
      timeout: 30_000,
    },
  );
});

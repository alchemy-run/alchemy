import * as Fly from "@alchemy.run/fly";
import type { MachineContainer } from "@alchemy.run/fly/Machine";
import { ensureStarted } from "@alchemy.run/fly/replicas";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Retry from "@distilled.cloud/fly-io/Retry";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { testName } from "../names.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const image =
  "docker-hub-mirror.fly.io/library/nginx@sha256:7396be67b6f53012a5cf955fa9040619294c25ccacf11e22af5de1b572fc756e";
const nextImage =
  "docker-hub-mirror.fly.io/library/nginx@sha256:ef8676b33d681f272ba429b27658bdd7e640963279714c96bddf1dc76307f7b6";

const workload = (
  sidecarVersion: string,
  includeObsolete = true,
  reorderedHealthChecks = false,
): MachineContainer[] => {
  const webChecks = [
    {
      name: "http",
      kind: "readiness" as const,
      http: { port: 80, method: "GET", path: "/", scheme: "http" as const },
      interval: 5,
      timeout: 2,
    },
    {
      name: "web-tcp",
      kind: "liveness" as const,
      tcp: { port: 80 },
      interval: 5,
      timeout: 2,
    },
  ];
  return [
    {
      name: "web",
      image,
      env: { ROLE: "web" },
      healthChecks: reorderedHealthChecks ? [webChecks[1]!, webChecks[0]!] : webChecks,
    },
    {
      name: "sidecar",
      image: sidecarVersion === "two" ? nextImage : image,
      cmd: ["sh", "-c", "sleep 300"],
      env: { ROLE: "sidecar", VERSION: sidecarVersion },
      dependsOn: [{ name: "web", condition: "healthy" as const }],
    },
    ...(includeObsolete ? [{ name: "obsolete", image, cmd: ["sh", "-c", "sleep 300"] }] : []),
  ];
};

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
describe.concurrent("Machine", () => {
  test.provider(
    "create, update, and delete a machine",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            return yield* Fly.Machine("Web", {
              app,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        yield* expectFound(
          Fly.Machine.lookup({ appName: created.appName, name: created.baseName ?? created.name }),
          created,
        );

        expect(created.machineId).toEqual(expect.any(String));
        expect(created.machineId.length).toBeGreaterThan(0);
        expect(created.machineIds).toEqual([created.machineId]);
        expect(created.count).toEqual(1);
        expect(created.appName).toEqual(expect.any(String));
        expect(created.name).toEqual(expect.any(String));
        expect(created.region).toEqual("iad");
        expect(created.state).toEqual("started");
        expect(created.privateIp).toEqual(expect.any(String));
        expect(created.guest?.cpus).toEqual(1);
        expect(created.guest?.memoryMb).toEqual(256);

        const fetched = yield* machines.getMachine({
          app_name: created.appName,
          machine_id: created.machineId,
        });
        expect(fetched.id).toEqual(created.machineId);
        expect(fetched.name).toEqual(created.name);
        expect(fetched.region).toEqual("iad");
        expect(fetched.state).toEqual("started");
        expect(fetched.config?.image).toEqual(expect.stringContaining("nginx"));
        expect(fetched.config?.guest?.cpus).toEqual(1);
        expect(fetched.config?.guest?.memory_mb).toEqual(256);
        expect(fetched.config?.metadata?.["alchemy.type"]).toEqual("Fly.Machine");
        expect(fetched.config?.metadata?.["alchemy.replica"]).toEqual("0");
        expect(fetched.config?.metadata?.["alchemy.stack"]).toEqual(expect.any(String));

        const updated = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            return yield* Fly.Machine("Web", {
              app,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
              env: { ALCHEMY_MARK: "updated" },
              metadata: { role: "web" },
              restart: { policy: "on-failure", maxRetries: 3 },
              services: [
                {
                  protocol: "tcp",
                  internalPort: 80,
                  ports: [{ port: 80, handlers: ["http"] }],
                  checks: [
                    {
                      type: "http",
                      port: 80,
                      interval: "20s",
                      timeout: "3s",
                      gracePeriod: "6s",
                      method: "HEAD",
                      path: "/",
                      protocol: "http",
                      headers: [
                        {
                          name: "X-Alchemy-Check",
                          values: ["ready", "routing"],
                        },
                      ],
                      tlsServerName: "example.com",
                      tlsSkipVerify: true,
                    },
                  ],
                },
              ],
            });
          }),
        );

        expect(updated.machineId).toEqual(created.machineId);
        expect(updated.appName).toEqual(created.appName);
        expect(updated.name).toEqual(created.name);
        expect(updated.region).toEqual("iad");
        expect(updated.state).toEqual("started");

        const refetched = yield* machines.getMachine({
          app_name: updated.appName,
          machine_id: updated.machineId,
        });
        expect(refetched.id).toEqual(created.machineId);
        expect(refetched.config?.env?.ALCHEMY_MARK).toEqual("updated");
        expect(refetched.config?.metadata?.role).toEqual("web");
        expect(refetched.config?.metadata?.["alchemy.type"]).toEqual("Fly.Machine");
        expect(refetched.config?.restart?.policy).toEqual("on-failure");
        expect(refetched.config?.restart?.max_retries).toEqual(3);
        expect(refetched.config?.services?.[0]?.internal_port).toEqual(80);
        expect(refetched.config?.services?.[0]?.ports?.[0]?.port).toEqual(80);
        const check = refetched.config?.services?.[0]?.checks?.[0];
        expect(check?.type).toEqual("http");
        expect(check?.port).toEqual(80);
        expect(check?.interval).toEqual("20s");
        expect(check?.timeout).toEqual("3s");
        expect(check?.grace_period).toEqual("6s");
        expect(check?.method).toEqual("HEAD");
        expect(check?.path).toEqual("/");
        expect(check?.protocol).toEqual("http");
        expect(check?.headers?.[0]?.name).toEqual("X-Alchemy-Check");
        expect(check?.headers?.[0]?.values).toEqual(["ready", "routing"]);
        expect(check?.tls_server_name).toEqual("example.com");
        expect(check?.tls_skip_verify).toEqual(true);

        yield* stack.destroy();

        const gone = yield* waitUntilGone(created.appName, created.machineId);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 180_000,
    },
  );

  test.provider(
    "starts an unlaunched machine and recovers from stale state",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deploy = (skipLaunch: boolean) =>
          stack.deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("LaunchSite");
              return yield* Fly.Machine("LaunchWeb", {
                app,
                region: "iad",
                image: "nginx:alpine",
                guest: { cpus: 1, memoryMb: 256 },
                skipLaunch,
                services: [
                  {
                    protocol: "tcp",
                    internalPort: 80,
                    checks: [
                      {
                        type: "http",
                        port: 80,
                        path: skipLaunch ? "/missing" : "/",
                        interval: "5s",
                        timeout: "2s",
                        gracePeriod: "1s",
                      },
                    ],
                  },
                ],
              });
            }),
          );
        const created = yield* deploy(true);
        const target = {
          app_name: created.appName,
          machine_id: created.machineId,
        };
        const unlaunched = yield* machines.getMachine(target);
        expect(["created", "stopped"]).toContain(unlaunched.state);
        yield* ensureStarted(created.appName, unlaunched, true);
        expect(["created", "stopped"]).toContain((yield* machines.getMachine(target)).state);

        const waitError = yield* machines
          .waitMachine({ ...target, state: "started", timeout: 1 })
          .pipe(Retry.none, Effect.flip);
        expect(["MachineWaitTimeout", "GatewayTimeout"]).toContain(waitError._tag);

        const launched = yield* deploy(false);
        expect(launched.machineId).toBe(created.machineId);
        expect(launched.state).toBe("started");
        const running = yield* machines.getMachine(target);

        const alreadyStarted = yield* ensureStarted(created.appName, unlaunched, false);
        expect(alreadyStarted.state).toBe("started");
        expect(alreadyStarted.instance_id).toBe(running.instance_id);

        yield* machines.stopMachine({ ...target, signal: "SIGTERM" });
        yield* machines
          .waitMachine({
            ...target,
            instance_id: running.instance_id,
            state: "stopped",
            timeout: 8,
          })
          .pipe(
            Effect.retry({
              while: (error) =>
                error._tag === "GatewayTimeout" || error._tag === "MachineWaitTimeout",
              schedule: Schedule.spaced("1 second"),
              times: 3,
            }),
          );
        expect((yield* machines.getMachine(target)).state).toBe("stopped");

        const restarted = yield* ensureStarted(created.appName, running, false);
        expect(restarted.state).toBe("started");
        expect((yield* machines.getMachine(target)).state).toBe("started");

        yield* stack.destroy();
        expect(yield* waitUntilGone(created.appName, created.machineId)).toBe("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "replace when name changes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("ReplaceSite");
            return yield* Fly.Machine("ReplaceWeb", {
              app,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );

        expect(created.region).toEqual("iad");

        const nextName = created.name.slice(0, -1) + (created.name.endsWith("z") ? "y" : "z");

        const replaced = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("ReplaceSite");
            return yield* Fly.Machine("ReplaceWeb", {
              app,
              name: nextName,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );

        expect(replaced.machineId).not.toEqual(created.machineId);
        expect(replaced.name).toEqual(nextName);
        expect(replaced.appName).toEqual(created.appName);
        expect(replaced.region).toEqual("iad");
        expect(replaced.state).toEqual("started");

        const fetched = yield* machines.getMachine({
          app_name: replaced.appName,
          machine_id: replaced.machineId,
        });
        expect(fetched.id).toEqual(replaced.machineId);
        expect(fetched.name).toEqual(nextName);

        const oldGone = yield* waitUntilGone(created.appName, created.machineId);
        expect(oldGone).toEqual("gone");

        // Moving regions while keeping the same pinned name in the same App must delete first.
        const movePinnedProgram = Effect.gen(function* () {
          const app = yield* Fly.App("ReplaceSite");
          return yield* Fly.Machine("ReplaceWeb", {
            app,
            name: nextName,
            region: "fra",
            image: "nginx:alpine",
            guest: { cpus: 1, memoryMb: 256 },
          });
        });
        const movePinnedPlan = yield* stack.plan(movePinnedProgram);
        expect(movePinnedPlan.resources.ReplaceWeb).toMatchObject({
          action: "replace",
          deleteFirst: true,
        });
        const movedPinned = yield* stack.deploy(movePinnedProgram);
        expect(movedPinned.machineId).not.toEqual(replaced.machineId);
        expect(movedPinned.name).toEqual(nextName);
        expect(movedPinned.region).toEqual("fra");
        const movedLive = yield* machines.getMachine({
          app_name: movedPinned.appName,
          machine_id: movedPinned.machineId,
        });
        expect(movedLive.name).toEqual(nextName);
        expect(movedLive.region).toEqual("fra");

        // Renaming to a different explicit name can create first.
        const renamePlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("ReplaceSite");
            return yield* Fly.Machine("ReplaceWeb", {
              app,
              name: testName("fly-mach-alt"),
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(renamePlan.resources.ReplaceWeb).toMatchObject({
          action: "replace",
          deleteFirst: false,
        });

        // Switching to a pending App while keeping the same pinned name can create first.
        const switchAppPinnedPlan = yield* stack.plan(
          Effect.gen(function* () {
            const pendingApp = yield* Fly.App("ReplacePendingSite");
            return yield* Fly.Machine("ReplaceWeb", {
              app: pendingApp,
              name: nextName,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(switchAppPinnedPlan.resources.ReplaceWeb).toMatchObject({
          action: "replace",
          deleteFirst: false,
        });

        // An unresolved pinned name in the same App may collide with the current name, so delete first.
        const unresolvedNamePlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("ReplaceSite");
            const pendingApp = yield* Fly.App("ReplacePendingName");
            return yield* Fly.Machine("ReplaceWeb", {
              app,
              name: pendingApp.appName,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(unresolvedNamePlan.resources.ReplaceWeb).toMatchObject({
          action: "replace",
          deleteFirst: true,
        });

        yield* stack.destroy();

        const gone = yield* waitUntilGone(movedPinned.appName, movedPinned.machineId);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "files are written into the machine and rewritten when they change",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const guestPath = "/etc/app/config.json";
        const extraPath = "/etc/app/extra.txt";
        const program = (contents: string, reordered = false) =>
          Effect.gen(function* () {
            const app = yield* Fly.App("FilesSite");
            const files = [
              { guestPath, rawValue: btoa(contents) },
              { guestPath: extraPath, rawValue: btoa("extra") },
            ];
            return yield* Fly.Machine("FilesWeb", {
              app,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
              files: reordered ? [files[1]!, files[0]!] : files,
            });
          });
        const read = (target: { app_name: string; machine_id: string }, filePath = guestPath) =>
          machines.execMachine({ ...target, command: ["cat", filePath], timeout: 10 }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              times: 8,
              until: (result) => result.exit_code === 0,
            }),
          );

        const first = '{"version":1}';
        const created = yield* stack.deploy(program(first));
        const target = { app_name: created.appName, machine_id: created.machineId };
        // Exactly what was sent: a field Fly added here would read as drift
        // and rewrite the Machine on every later update.
        const observed = yield* machines.getMachine(target);
        expect(observed.config?.files).toEqual([
          { guest_path: guestPath, raw_value: btoa(first) },
          { guest_path: extraPath, raw_value: btoa("extra") },
        ]);
        expect((yield* read(target)).stdout).toEqual(first);
        expect((yield* read(target, extraPath)).stdout).toEqual("extra");

        const plan = yield* stack.plan(program(first));
        expect(plan.resources.FilesWeb?.action).toEqual("noop");

        // Reordering files must neither plan an update nor restart the Machine.
        const reorderedPlan = yield* stack.plan(program(first, true));
        expect(reorderedPlan.resources.FilesWeb?.action).toEqual("noop");
        const reordered = yield* stack.deploy(program(first, true), { force: true });
        expect(reordered.machineId).toEqual(created.machineId);
        expect((yield* machines.getMachine(target)).instance_id).toEqual(observed.instance_id);

        const second = '{"version":2}';
        const updated = yield* stack.deploy(program(second));
        expect(updated.machineId).toEqual(created.machineId);
        const after = yield* machines.getMachine(target);
        expect(after.config?.files).toEqual([
          { guest_path: guestPath, raw_value: btoa(second) },
          { guest_path: extraPath, raw_value: btoa("extra") },
        ]);
        expect((yield* read(target)).stdout).toEqual(second);

        yield* stack.destroy();

        const gone = yield* waitUntilGone(created.appName, created.machineId);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "list enumerates the deployed machine",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("ListSite");
            return yield* Fly.Machine("ListWeb", {
              app,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );

        const provider = yield* Provider.findProvider(Fly.Machine);
        const all = yield* provider.list();
        const found = all.find((machine) => machine.machineId === deployed.machineId);
        expect(found).toBeDefined();
        expect(found?.appName).toEqual(deployed.appName);
        expect(found?.name).toEqual(deployed.name);
        expect(found?.region).toEqual("iad");
        expect(found?.state).toEqual("started");

        yield* stack.destroy();

        const gone = yield* waitUntilGone(deployed.appName, deployed.machineId);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "destroy recovers a machine whose initial service checks failed",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("UnhealthySite"));
        const result = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("UnhealthySite");
              return yield* Fly.Machine("UnhealthyWeb", {
                app,
                region: "iad",
                image: "nginx:alpine",
                guest: { cpus: 1, memoryMb: 256 },
                count: 2,
                services: [
                  {
                    protocol: "tcp",
                    internalPort: 80,
                    checks: [
                      {
                        type: "http",
                        port: 80,
                        path: "/missing",
                        interval: "5s",
                        timeout: "2s",
                        gracePeriod: "1s",
                      },
                    ],
                  },
                ],
              });
            }),
          )
          .pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure).toMatchObject({
            _tag: "Fly.ReplicaChecksNotPassing",
          });
        }
        const live = yield* machines.listMachines({ app_name: app.appName });
        expect(live.filter((machine) => machine.state !== "destroyed")).toHaveLength(1);
        yield* stack.destroy();
        for (const machine of live) {
          expect(yield* waitUntilGone(app.appName, machine.id!)).toBe("gone");
        }
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "count 2 waits for checks and leaves the next replica unchanged on failure",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deploy = (path: string) =>
          stack.deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("CheckSite");
              return yield* Fly.Machine("CheckWeb", {
                app,
                region: "iad",
                image: "nginx:alpine",
                guest: { cpus: 1, memoryMb: 256 },
                count: 2,
                services: [
                  {
                    protocol: "tcp",
                    internalPort: 80,
                    ports: [{ port: 80, handlers: ["http"] }],
                    checks: [
                      {
                        type: "http",
                        port: 80,
                        method: "GET",
                        path,
                        protocol: "http",
                        interval: "5s",
                        timeout: "2s",
                        gracePeriod: "5s",
                      },
                      {
                        type: "tcp",
                        port: 80,
                        interval: "5s",
                        timeout: "2s",
                        gracePeriod: "5s",
                      },
                    ],
                  },
                ],
              });
            }),
          );

        const deployed = yield* deploy("/");
        expect(deployed.count).toEqual(2);
        expect(deployed.machineIds).toHaveLength(2);
        expect(deployed.replicas).toHaveLength(2);
        expect(deployed.state).toEqual("started");
        expect(deployed.replicas[0]?.state).toEqual("started");
        expect(deployed.replicas[1]?.state).toEqual("started");

        for (const machineId of deployed.machineIds) {
          const live = yield* machines.getMachine({
            app_name: deployed.appName,
            machine_id: machineId,
          });
          expect(live.state).toEqual("started");
          const serviceChecks =
            live.checks?.filter((check) => check.name?.startsWith("servicecheck-")) ?? [];
          expect(serviceChecks).toHaveLength(2);
          expect(serviceChecks.every((check) => check.status === "passing")).toEqual(true);
        }

        const secondBefore = yield* machines.getMachine({
          app_name: deployed.appName,
          machine_id: deployed.machineIds[1]!,
        });
        const failed = yield* deploy("/missing").pipe(Effect.result);
        expect(Result.isFailure(failed)).toBe(true);
        if (Result.isFailure(failed)) {
          expect(failed.failure).toMatchObject({
            _tag: "Fly.ReplicaChecksNotPassing",
          });
        }
        const first = yield* machines.getMachine({
          app_name: deployed.appName,
          machine_id: deployed.machineIds[0]!,
        });
        const second = yield* machines.getMachine({
          app_name: deployed.appName,
          machine_id: deployed.machineIds[1]!,
        });
        expect(first.config?.services?.[0]?.checks?.[0]?.path).toBe("/missing");
        expect(first.checks?.some((check) => check.status !== "passing")).toBe(true);
        expect(second.config?.services?.[0]?.checks?.[0]?.path).toBe("/");
        expect(second.instance_id).toBe(secondBefore.instance_id);

        const recovered = yield* deploy("/");
        expect(recovered.machineIds).toEqual(deployed.machineIds);
        for (const machineId of recovered.machineIds) {
          const live = yield* machines.getMachine({
            app_name: recovered.appName,
            machine_id: machineId,
          });
          expect(live.checks?.filter((check) => check.name?.startsWith("servicecheck-"))).toEqual([
            expect.objectContaining({ status: "passing" }),
            expect.objectContaining({ status: "passing" }),
          ]);
        }
        yield* stack.destroy();

        for (const machineId of deployed.machineIds) {
          const gone = yield* waitUntilGone(deployed.appName, machineId);
          expect(gone).toEqual("gone");
        }
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 180_000,
    },
  );

  test.provider(
    "rolling named containers preserve group, digest pins, and mounted data",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const program = (
          version: string,
          options: {
            includeObsolete?: boolean;
            reorderedHealthChecks?: boolean;
            region?: string;
          } = {},
        ) =>
          Effect.gen(function* () {
            const app = yield* Fly.App("MultiContainerSite");
            return yield* Fly.Machine("Group", {
              app,
              ...(options.region === undefined ? {} : { region: options.region }),
              guest: { cpus: 1, memoryMb: 256 },
              env: { COMMON: "machine", ROLE: "machine" },
              containers: workload(
                version,
                options.includeObsolete ?? true,
                options.reorderedHealthChecks ?? false,
              ),
              mounts: [{ path: "/data", sizeGb: 1, encrypted: true }],
            });
          });
        const deploy = (
          version: string,
          options: {
            includeObsolete?: boolean;
            reorderedHealthChecks?: boolean;
            region?: string;
            force?: boolean;
          } = {},
        ) =>
          options.force
            ? stack.deploy(program(version, options), { force: true })
            : stack.deploy(program(version, options));
        const first = yield* deploy("one", { region: "fra" });
        expect(first.state).toEqual("started");
        const target = { app_name: first.appName, machine_id: first.machineId };
        const observed = yield* machines.getMachine(target);
        expect(observed.config?.containers?.map((container) => container.name)).toEqual([
          "web",
          "sidecar",
          "obsolete",
        ]);
        expect(observed.config?.containers?.map((container) => container.image)).toEqual([
          image,
          image,
          image,
        ]);
        expect(observed.config?.env?.COMMON).toEqual("machine");
        expect(observed.config?.containers?.[0]?.env?.ROLE).toEqual("web");
        expect(observed.config?.containers?.[1]?.env?.ROLE).toEqual("sidecar");
        expect(observed.config?.containers?.[1]?.depends_on).toEqual([
          { name: "web", condition: "healthy" },
        ]);

        const connected = yield* machines
          .execMachine({
            ...target,
            container: "sidecar",
            command: [
              "sh",
              "-c",
              "wget -qO- http://127.0.0.1:80/ | grep -q 'Welcome to nginx' && printf connected",
            ],
            timeout: 10,
          })
          .pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              times: 8,
              until: (result) => result.stdout?.includes("connected") === true,
            }),
          );
        expect(connected.stdout).toContain("connected");
        expect(connected.exit_code).toBe(0);
        const environment = yield* machines.execMachine({
          ...target,
          container: "sidecar",
          command: ["sh", "-c", 'printf "%s|%s" "$COMMON" "$ROLE"'],
          timeout: 10,
        });
        expect(environment.stdout).toContain("machine|sidecar");
        expect(environment.exit_code).toBe(0);
        const written = yield* machines.execMachine({
          ...target,
          container: "web",
          command: [
            "sh",
            "-c",
            "printf persistent > /data/ogm-1764-marker && cat /data/ogm-1764-marker",
          ],
          timeout: 10,
        });
        expect(written.stdout).toContain("persistent");

        // Reordering container healthChecks must neither plan an update nor restart the Machine.
        const reorderedPlan = yield* stack.plan(
          program("one", { region: "fra", reorderedHealthChecks: true }),
        );
        expect(reorderedPlan.resources.Group?.action).toEqual("noop");
        const unchanged = yield* deploy("one", {
          region: "fra",
          reorderedHealthChecks: true,
          force: true,
        });
        expect(unchanged.machineId).toEqual(first.machineId);
        const same = yield* machines.getMachine(target);
        expect(same.instance_id).toEqual(observed.instance_id);

        // Omitting region on a subsequent update keeps the deployed "fra" region and volume in place.
        const omittedRegionPlan = yield* stack.plan(program("one"));
        expect(omittedRegionPlan.resources.Group?.action).toEqual("noop");
        const updated = yield* deploy("two", { includeObsolete: false });
        expect(updated.machineId).toEqual(first.machineId);
        expect(updated.region).toEqual("fra");
        expect(updated.mounts[0]?.volumeId).toEqual(first.mounts[0]?.volumeId);
        const after = yield* machines.getMachine(target);
        expect(after.region).toEqual("fra");
        expect(after.config?.containers?.map((container) => container.name)).toEqual([
          "web",
          "sidecar",
        ]);
        expect(after.config?.containers?.map((container) => container.image)).toEqual([
          image,
          nextImage,
        ]);
        expect(after.config?.containers?.[1]?.env?.VERSION).toEqual("two");
        const persisted = yield* machines.execMachine({
          ...target,
          container: "web",
          command: ["cat", "/data/ogm-1764-marker"],
          timeout: 10,
        });
        expect(persisted.stdout).toContain("persistent");
        yield* stack.destroy();
        const gone = yield* machines.getApp({ app_name: first.appName }).pipe(
          Effect.as(false),
          Effect.catchTag("NotFound", () => Effect.succeed(true)),
        );
        expect(gone).toBe(true);
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "rerun converges on a named group already updated outside Alchemy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deploy = (sidecarImage: string) =>
          stack.deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("InterruptedMultiContainerSite");
              return yield* Fly.Machine("Group", {
                app,
                region: "fra",
                guest: { cpus: 1, memoryMb: 256 },
                mounts: [{ path: "/data", sizeGb: 1, encrypted: true }],
                containers: [
                  { name: "web", image },
                  {
                    name: "sidecar",
                    image: sidecarImage,
                    cmd: ["sh", "-c", "sleep 300"],
                  },
                ],
              });
            }),
          );
        const first = yield* deploy(image);
        const target = { app_name: first.appName, machine_id: first.machineId };

        // Apply the next deployment directly, as if Fly accepted Alchemy's
        // update but the response never arrived.
        const before = yield* machines.getMachine(target);
        const accepted = yield* machines.updateMachine({
          ...target,
          config: {
            ...before.config,
            containers: before.config?.containers?.map((container) =>
              container.name === "sidecar" ? { ...container, image: nextImage } : container,
            ),
          },
        });
        yield* machines.waitMachine({
          ...target,
          state: "started",
          instance_id: accepted.instance_id,
          timeout: 30,
        });

        const converged = yield* deploy(nextImage);
        expect(converged.machineId).toBe(first.machineId);
        expect(converged.mounts[0]?.volumeId).toBe(first.mounts[0]?.volumeId);
        const observed = yield* machines.getMachine(target);
        expect(observed.instance_id).toBe(accepted.instance_id);
        expect(
          observed.config?.containers?.map(({ name, image }) => ({
            name,
            image,
          })),
        ).toEqual([
          { name: "web", image },
          { name: "sidecar", image: nextImage },
        ]);
        const inventory = (yield* machines.listMachines({
          app_name: first.appName,
        })).filter((machine) => machine.state !== "destroyed");
        expect(inventory.map(({ id }) => id)).toEqual([first.machineId]);
        const volumes = yield* machines.listVolumes({ app_name: first.appName });
        expect(volumes.map(({ id }) => id)).toEqual([first.mounts[0]?.volumeId]);
        yield* stack.destroy();
        const gone = yield* machines.getApp({ app_name: first.appName }).pipe(
          Effect.as(false),
          Effect.catchTag("NotFound", () => Effect.succeed(true)),
        );
        expect(gone).toBe(true);
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "rerun updates a machine whose Alchemy metadata was removed outside Alchemy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deploy = (mark: string) =>
          stack.deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("StrippedMetadataSite");
              return yield* Fly.Machine("Web", {
                app,
                region: "iad",
                image: "nginx:alpine",
                guest: { cpus: 1, memoryMb: 256 },
                env: { ALCHEMY_MARK: mark },
              });
            }),
          );
        const first = yield* deploy("one");
        const target = { app_name: first.appName, machine_id: first.machineId };

        // Replace the config without Alchemy's metadata, as `flyctl` does when
        // it updates a Machine it didn't create.
        const before = yield* machines.getMachine(target);
        const stripped = yield* machines.updateMachine({
          ...target,
          config: {
            ...before.config,
            metadata: Object.fromEntries(
              Object.entries(before.config?.metadata ?? {}).filter(
                ([key]) => !key.startsWith("alchemy."),
              ),
            ),
          },
        });
        yield* machines.waitMachine({
          ...target,
          state: "started",
          instance_id: stripped.instance_id,
          timeout: 30,
        });

        const updated = yield* deploy("two");
        expect(updated.machineIds).toEqual([first.machineId]);
        const inventory = (yield* machines.listMachines({
          app_name: first.appName,
        })).filter((machine) => machine.state !== "destroyed");
        expect(inventory.map(({ id }) => id)).toEqual([first.machineId]);
        const observed = yield* machines.getMachine(target);
        expect(observed.config?.env?.ALCHEMY_MARK).toEqual("two");
        expect(observed.config?.metadata?.["alchemy.type"]).toEqual("Fly.Machine");

        yield* stack.destroy();
        expect(yield* waitUntilGone(first.appName, first.machineId)).toBe("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "invalid container groups fail before any Machine is created",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("InvalidContainerSite"));
        const invalid: Array<[string, MachineContainer[]]> = [
          ["empty group", []],
          ["empty image", [{ name: "web", image: "" }]],
          [
            "duplicate names",
            [
              { name: "web", image },
              { name: "web", image: nextImage },
            ],
          ],
          ["undeclared dependency", [{ name: "web", image, dependsOn: [{ name: "absent" }] }]],
          ["self-dependency", [{ name: "web", image, dependsOn: [{ name: "web" }] }]],
          [
            "dependency cycle",
            [
              { name: "web", image, dependsOn: [{ name: "sidecar" }] },
              { name: "sidecar", image, dependsOn: [{ name: "web" }] },
            ],
          ],
          [
            "exec override",
            // @ts-expect-error Fly accepts container exec without running it
            [{ name: "web", image, exec: ["nginx", "-g", "daemon off;"] }],
          ],
        ];
        for (const [label, containers] of invalid) {
          const failed = yield* stack
            .deploy(
              Effect.gen(function* () {
                const app = yield* Fly.App("InvalidContainerSite");
                return yield* Fly.Machine("Group", {
                  app,
                  region: "iad",
                  guest: { cpus: 1, memoryMb: 256 },
                  containers,
                });
              }),
            )
            .pipe(Effect.flip);
          expect(failed, label).toMatchObject({
            _tag: "Fly.InvalidMachineContainers",
          });
        }
        const failed = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("InvalidContainerSite");
              return yield* Fly.Machine("Group", {
                app,
                region: "iad",
                guest: { cpus: 1, memoryMb: 256 },
                containers: [
                  {
                    name: "web",
                    image: "docker-hub-mirror.fly.io/library/nginx:alpine",
                  },
                ],
                checks: { ready: { type: "tcp", port: 80 } },
                deploy: { strategy: "bluegreen" },
              });
            }),
          )
          .pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "Fly.InvalidDeployment" });
        const upperDigest = image.replace(
          /@sha256:([a-f0-9]{64})$/,
          (_, hex: string) => `@sha256:${hex.toUpperCase()}`,
        );
        const failedUpper = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("InvalidContainerSite");
              return yield* Fly.Machine("Group", {
                app,
                region: "iad",
                guest: { cpus: 1, memoryMb: 256 },
                containers: [{ name: "web", image: upperDigest }],
                checks: { ready: { type: "tcp", port: 80 } },
                deploy: { strategy: "bluegreen" },
              });
            }),
          )
          .pipe(Effect.flip);
        expect(failedUpper).toMatchObject({
          _tag: "Fly.InvalidDeployment",
          message: expect.stringContaining("lowercase"),
        });
        // Fly accepts Machine-level files beside containers and writes them
        // into none of them.
        const withFiles = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("InvalidContainerSite");
              return yield* Fly.Machine("Group", {
                app,
                region: "iad",
                guest: { cpus: 1, memoryMb: 256 },
                containers: [{ name: "web", image }],
                // The types reject files beside containers; an untyped caller still reaches the check.
                ...({
                  files: [{ guestPath: "/etc/app/config.json", rawValue: btoa("{}") }],
                } as {}),
              });
            }),
          )
          .pipe(Effect.flip);
        expect(withFiles).toMatchObject({
          _tag: "Fly.InvalidMachineContainers",
          message: expect.stringContaining("files is only supported with image"),
        });
        const live = yield* machines.listMachines({ app_name: app.appName });
        expect(live.filter((machine) => machine.state !== "destroyed")).toEqual([]);
        yield* stack.destroy();
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "keeps region when omitted and plans field-wise replacements with safe deleteFirst",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            return yield* Fly.Machine("RegionWeb", {
              app,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(created.region).toEqual("fra");

        // Omitting region on update preserves the deployed region instead of forcing replace.
        const omittedPlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            return yield* Fly.Machine("RegionWeb", {
              app,
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(omittedPlan.resources.RegionWeb?.action).toEqual("noop");

        // An in-place App update keeps appName stable; the Machine stays noop.
        const appUpdatePlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite", { enableSubdomains: true });
            return yield* Fly.Machine("RegionWeb", {
              app,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(appUpdatePlan.resources.RegionSite?.action).toEqual("update");
        expect(appUpdatePlan.resources.RegionWeb?.action).toEqual("noop");

        // Adding a binding on unchanged Machine props still plans an update.
        const bindingChangePlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            const machine = yield* Fly.Machine("RegionWeb", {
              app,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
            yield* machine.bind("ExtraEnv", { env: { BOUND: "1" } });
            return machine;
          }),
        );
        expect(bindingChangePlan.resources.RegionWeb?.action).toEqual("update");

        // An unresolved region plans a create-first replacement when the name is unpinned.
        const unresolvedRegionPlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            const pending = yield* Fly.App("RegionPendingRegion");
            return yield* Fly.Machine("RegionWeb", {
              app,
              region: pending.appName,
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(unresolvedRegionPlan.resources.RegionWeb).toMatchObject({
          action: "replace",
          deleteFirst: false,
        });

        // Published UDP services are allowed in blue/green when readiness checks exist.
        const udpService = {
          protocol: "udp",
          internalPort: 5353,
          ports: [{ port: 5353 }],
        };
        const udpBlueGreenPlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            return yield* Fly.Machine("RegionWeb", {
              app,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
              services: [udpService],
              checks: { ready: { type: "tcp", port: 80 } },
              deploy: { strategy: "bluegreen" },
            });
          }),
        );
        expect(udpBlueGreenPlan.resources.RegionWeb?.action).toEqual("update");

        const udpMissingChecks = yield* stack
          .plan(
            Effect.gen(function* () {
              const app = yield* Fly.App("RegionSite");
              return yield* Fly.Machine("RegionWeb", {
                app,
                region: "fra",
                image: "nginx:alpine",
                guest: { cpus: 1, memoryMb: 256 },
                services: [udpService],
                deploy: { strategy: "bluegreen" },
              });
            }),
          )
          .pipe(Effect.flip);
        expect(udpMissingChecks).toMatchObject({
          _tag: "Fly.InvalidDeployment",
          message: "Blue/green deployments require readiness checks.",
        });

        const udpUncheckedTcp = yield* stack
          .plan(
            Effect.gen(function* () {
              const app = yield* Fly.App("RegionSite");
              return yield* Fly.Machine("RegionWeb", {
                app,
                region: "fra",
                image: "nginx:alpine",
                guest: { cpus: 1, memoryMb: 256 },
                services: [
                  udpService,
                  { protocol: "tcp", internalPort: 80, ports: [{ port: 80 }] },
                ],
                checks: { ready: { type: "tcp", port: 80 } },
                deploy: { strategy: "bluegreen" },
              });
            }),
          )
          .pipe(Effect.flip);
        expect(udpUncheckedTcp).toMatchObject({
          _tag: "Fly.InvalidDeployment",
          message:
            "Every published TCP service needs a service health check for blue/green deployment.",
        });

        // An unresolved sibling prop alone plans an in-place update, not a replacement.
        const unresolvedEnvPlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            const pending = yield* Fly.App("RegionPendingSibling");
            return yield* Fly.Machine("RegionWeb", {
              app,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
              env: { PENDING_APP: pending.appName },
            });
          }),
        );
        expect(unresolvedEnvPlan.resources.RegionWeb?.action).toEqual("update");

        // A region change still plans replace (create-first for unpinned names) despite unresolved env.
        const unresolvedEnvWithRegionPlan = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("RegionSite");
            const pending = yield* Fly.App("RegionPendingSibling");
            return yield* Fly.Machine("RegionWeb", {
              app,
              region: "iad",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
              env: { PENDING_APP: pending.appName },
            });
          }),
        );
        expect(unresolvedEnvWithRegionPlan.resources.RegionWeb).toMatchObject({
          action: "replace",
          deleteFirst: false,
        });

        // Switching to a pending App plans replace with deleteFirst: false.
        const unresolvedAppPlan = yield* stack.plan(
          Effect.gen(function* () {
            const pending = yield* Fly.App("RegionPendingParent");
            return yield* Fly.Machine("RegionWeb", {
              app: pending,
              region: "fra",
              image: "nginx:alpine",
              guest: { cpus: 1, memoryMb: 256 },
            });
          }),
        );
        expect(unresolvedAppPlan.resources.RegionWeb).toMatchObject({
          action: "replace",
          deleteFirst: false,
        });

        // Moving regions with an unpinned name creates the new Machine first.
        const moveUnpinnedProgram = Effect.gen(function* () {
          const app = yield* Fly.App("RegionSite");
          return yield* Fly.Machine("RegionWeb", {
            app,
            region: "iad",
            image: "nginx:alpine",
            guest: { cpus: 1, memoryMb: 256 },
          });
        });
        const moveUnpinnedPlan = yield* stack.plan(moveUnpinnedProgram);
        expect(moveUnpinnedPlan.resources.RegionWeb).toMatchObject({
          action: "replace",
          deleteFirst: false,
        });
        const movedUnpinned = yield* stack.deploy(moveUnpinnedProgram);
        expect(movedUnpinned.machineId).not.toEqual(created.machineId);
        expect(movedUnpinned.region).toEqual("iad");
        expect(yield* waitUntilGone(created.appName, created.machineId)).toEqual("gone");

        yield* stack.destroy();
        expect(yield* waitUntilGone(movedUnpinned.appName, movedUnpinned.machineId)).toEqual(
          "gone",
        );
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 180_000,
    },
  );
});

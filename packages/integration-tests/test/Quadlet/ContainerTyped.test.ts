import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import { activeState, podmanInspect, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const STAYS_UP = ["sh", "-c", "trap 'exit 0' TERM; sleep 300 & wait"];

test.provider(
  "applies typed props to the container, and lets a raw key replace a typed one",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const name = `alchemy-test-quadlet-typed-${stack.stage}`.toLowerCase();

      const deploy = (raw?: Record<string, string[]>) =>
        Effect.gen(function* () {
          const data = yield* Quadlet.Volume("Data", { scope: "user" });
          const app = yield* Quadlet.Container("app", {
            image: "docker.io/library/alpine:3",
            exec: STAYS_UP,
            // Values systemd would split or expand are written literally.
            environment: { GREETING: "hello world", PRICE: "100%", HOME_DIR: "$HOME" },
            labels: { "acme.owner": "team a" },
            volumes: [
              { source: data, target: "/data" },
              { source: "/tmp", target: "/host-tmp", readOnly: true },
            ],
            tmpfs: [{ path: "/scratch", size: "16m" }],
            workdir: "/data",
            user: "1000",
            healthCheck: { command: ["echo", "hello world"], interval: "30s" },
            restart: "on-failure",
            container: { ContainerName: name, ...raw },
            service: { TimeoutStartSec: "120" },
            scope: "user",
          });
          return { data, app };
        });

      yield* stack.destroy();

      const { data, app } = yield* stack.deploy(deploy());
      expect(yield* activeState(app.unitName)).toBe("active");

      // What the engine applied, not what the file says.
      const inspected = yield* podmanInspect(name);
      expect(inspected.Config.Env).toContain("GREETING=hello world");
      expect(inspected.Config.Env).toContain("PRICE=100%");
      expect(inspected.Config.Env).toContain("HOME_DIR=$HOME");
      expect(inspected.Config.Labels["acme.owner"]).toBe("team a");
      expect(inspected.Config.WorkingDir).toBe("/data");
      expect(inspected.Config.User).toBe("1000");
      expect(inspected.Config.Healthcheck?.Test).toEqual(["CMD-SHELL", "echo 'hello world'"]);
      expect(inspected.HostConfig.Tmpfs?.["/scratch"]).toContain("size=16m");
      const volume = inspected.Mounts.find((mount) => mount.Destination === "/data");
      expect(volume?.Type).toBe("volume");
      expect(volume?.Name).toBe(data.objectName);
      const bind = inspected.Mounts.find((mount) => mount.Destination === "/host-tmp");
      expect(bind?.Type).toBe("bind");
      expect(bind?.RW).toBe(false);
      expect(
        (yield* run(["systemctl", "--user", "show", app.unitName, "-p", "Restart", "--value"]))
          .stdout,
      ).toBe("on-failure");

      // Unchanged props plan nothing.
      expect((yield* stack.plan(deploy())).resources.app?.action).toBe("noop");

      // A key set in the raw section replaces the typed one of the same name, whole.
      yield* stack.deploy(deploy({ Environment: ["ONLY=raw"] }));
      const replaced = yield* podmanInspect(name);
      expect(replaced.Config.Env).toContain("ONLY=raw");
      expect(replaced.Config.Env).not.toContain("GREETING=hello world");
      expect(yield* fs.readFileString(app.path)).toContain("Environment=ONLY=raw");

      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 180_000 },
);

test.provider(
  "renders only keys the Quadlet generator accepts, for every typed prop",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      const deploy = () =>
        Effect.gen(function* () {
          const pod = yield* Quadlet.Pod("pod", {
            ports: [{ external: 18080, internal: 80, hostIp: "127.0.0.1", protocol: "udp" }],
            networks: ["host"],
            volumes: [{ source: "/tmp", target: "/pod-tmp", readOnly: true, options: ["z"] }],
            labels: { "acme.tier": "web tier" },
            hostname: "podhost",
            dns: ["9.9.9.9"],
            scope: "user",
            running: false,
          });
          const secret = yield* Quadlet.Secret("secret", { value: Redacted.make("v") });
          const app = yield* Quadlet.Container("app", {
            image: "docker.io/library/alpine:3",
            exec: ["echo", "it's 100%", "$HOME"],
            entrypoint: ["/bin/sh", "-c"],
            environment: { A: "1" },
            environmentFiles: ["/etc/hostname"],
            secrets: [
              secret,
              { secret, type: "mount", target: "token", mode: "0400", uid: "0", gid: "0" },
            ],
            pod,
            user: "1000",
            group: "1000",
            workdir: "/tmp",
            tmpfs: [{ path: "/scratch", size: "8m", mode: "1777" }],
            readOnly: true,
            devices: ["/dev/null"],
            capabilities: { add: ["NET_RAW"], drop: ["MKNOD"] },
            memory: "128m",
            autoUpdate: "registry",
            healthCheck: {
              command: "true",
              interval: "10s",
              timeout: "3s",
              retries: 2,
              startPeriod: "1s",
              onFailure: "kill",
            },
            hostname: "apphost",
            dns: ["9.9.9.9"],
            labels: { "acme.owner": "team a" },
            restart: "always",
            scope: "user",
            running: false,
          });
          return { pod, app };
        });

      yield* stack.destroy();
      const { app, pod } = yield* stack.deploy(deploy());

      // The generator turned both files into units: it drops a file with a key it rejects.
      expect(app.unitState?.loadState).toBe("loaded");
      expect(pod.unitState?.loadState).toBe("loaded");
      const file = yield* fs.readFileString(app.path);
      expect(file).toContain('Exec=echo "it\'s 100%%" $$HOME');
      expect(file).toContain(`Pod=${pod.ref}`);
      expect(file).toContain("Secret=");
      expect(file).toContain("type=mount,target=token,mode=0400,uid=0,gid=0");

      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 120_000 },
);

test.provider(
  "applies the stop, limit, logging and health props to the running container, and restarts on a change",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-limits-${stack.stage}`.toLowerCase();

      const deploy = (stopTimeout: number) =>
        Quadlet.Container("app", {
          image: "docker.io/library/alpine:3",
          // The entrypoint is two words, so Podman needs it as a JSON array.
          entrypoint: ["/bin/sh", "-c"],
          exec: ["trap 'exit 0' TERM INT; sleep 300 & wait"],
          stopSignal: "SIGINT",
          stopTimeout,
          ulimits: { nofile: "1024:2048" },
          sysctls: { "net.core.somaxconn": "1024" },
          shmSize: "64m",
          pidsLimit: 100,
          annotations: { "acme.note": "typed props" },
          logDriver: "journald",
          logOptions: { tag: "typed" },
          runInit: true,
          timezone: "UTC",
          // `healthy` holds the unit in `activating` until the startup probe passes.
          notify: "healthy",
          healthCheck: {
            command: "true",
            interval: "1s",
            startup: { command: "true", interval: "1s", successes: 1 },
          },
          container: { ContainerName: name },
          // A probe that never passes would otherwise block `systemctl start` for the 900s default.
          service: { TimeoutStartSec: "60" },
          scope: "user",
        });

      yield* stack.destroy();

      const app = yield* stack.deploy(deploy(20));
      expect(yield* activeState(app.unitName)).toBe("active");

      const before = yield* podmanInspect(name);
      expect(before.Config.Entrypoint).toEqual(["/bin/sh", "-c"]);
      expect(before.Config.StopSignal).toBe("SIGINT");
      expect(before.Config.StopTimeout).toBe(20);
      expect(before.Config.Annotations?.["acme.note"]).toBe("typed props");
      expect(before.Config.Timezone).toBe("UTC");
      expect(before.Config.StartupHealthCheck?.Test).toEqual(["CMD-SHELL", "true"]);
      // Rootless Podman adds an `RLIMIT_NPROC` of its own: the requested limit is among them.
      expect(before.HostConfig.Ulimits).toContainEqual({
        Name: "RLIMIT_NOFILE",
        Soft: 1024,
        Hard: 2048,
      });
      expect(before.HostConfig.ShmSize).toBe(64 * 1024 * 1024);
      expect(before.HostConfig.PidsLimit).toBe(100);
      expect(before.HostConfig.Init).toBe(true);
      expect(before.HostConfig.LogConfig).toMatchObject({ Type: "journald", Tag: "typed" });
      // The sysctl is not in `inspect`: read it from inside the container.
      expect(
        (yield* run(["podman", "exec", name, "cat", "/proc/sys/net/core/somaxconn"])).stdout,
      ).toBe("1024");
      expect((yield* stack.plan(deploy(20))).resources.app?.action).toBe("noop");

      // Changing one prop restarts the container and leaves the others as they were.
      yield* stack.deploy(deploy(30));
      const after = yield* podmanInspect(name);
      expect(after.Id).not.toBe(before.Id);
      expect(after.Config.StopTimeout).toBe(30);
      expect(after.Config.StopSignal).toBe("SIGINT");
      expect(after.HostConfig.Ulimits).toEqual(before.HostConfig.Ulimits);
      expect(after.HostConfig.PidsLimit).toBe(100);

      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 180_000 },
);

test.provider(
  "applies the umask, masked paths, read-only root and exposed ports to the running container",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-hardened-${stack.stage}`.toLowerCase();

      const app = Quadlet.Container("app", {
        image: "docker.io/library/alpine:3",
        exec: STAYS_UP,
        umask: "0077",
        mask: ["/proc/kcore"],
        readOnly: true,
        readOnlyTmpfs: false,
        exposeHostPorts: [8080, "50-52"],
        container: { ContainerName: name },
        service: { TimeoutStartSec: "120" },
        scope: "user",
      });

      yield* stack.destroy();
      const deployed = yield* stack.deploy(app);
      expect(yield* activeState(deployed.unitName)).toBe("active");

      const inspected = yield* podmanInspect(name);
      expect(inspected.Config.Umask).toBe("0077");
      expect(inspected.HostConfig.ReadonlyRootfs).toBe(true);
      expect(Object.keys(inspected.Config.ExposedPorts ?? {}).sort()).toEqual([
        "50/tcp",
        "51/tcp",
        "52/tcp",
        "8080/tcp",
      ]);
      // The processes see the setting, not just the config: a masked path is `/dev/null` (1,3).
      expect((yield* run(["podman", "exec", name, "sh", "-c", "umask"])).stdout).toBe("0077");
      expect(
        (yield* run(["podman", "exec", name, "stat", "-c", "%t,%T", "/proc/kcore"])).stdout,
      ).toBe("1,3");
      expect((yield* stack.plan(app)).resources.app?.action).toBe("noop");

      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 180_000 },
);

test.provider(
  "writes the install targets and the quadlet settings, and re-renders the unit when they change",
  (stack) =>
    Effect.gen(function* () {
      const base = `alchemy-test-quadlet-install-${stack.stage}`.toLowerCase();
      const show = (unit: string, property: string) =>
        run(["systemctl", "--user", "show", unit, `--property=${property}`, "--value"]).pipe(
          Effect.map((result) => result.stdout),
        );

      const deploy = (waitForNetwork: boolean) =>
        Effect.gen(function* () {
          const plain = yield* Quadlet.Container("Plain", {
            name: `${base}-plain`,
            image: "docker.io/library/alpine:3",
            exec: STAYS_UP,
            service: { TimeoutStartSec: "120" },
            scope: "user",
          });
          const wired = yield* Quadlet.Container("Wired", {
            name: `${base}-wired`,
            image: "docker.io/library/alpine:3",
            exec: STAYS_UP,
            install: { wantedBy: ["default.target"], alias: [`${base}-alias.service`] },
            quadlet: { defaultDependencies: waitForNetwork },
            service: { TimeoutStartSec: "120" },
            scope: "user",
          });
          return { plain, wired };
        });

      yield* stack.destroy();

      const { plain, wired } = yield* stack.deploy(deploy(false));
      expect(yield* activeState(wired.unitName)).toBe("active");
      expect(yield* show(wired.unitName, "WantedBy")).toContain("default.target");
      expect(yield* show(wired.unitName, "Names")).toContain(`${base}-alias.service`);
      // Quadlet orders a unit after the network by default: `defaultDependencies: false` leaves that out.
      expect(yield* show(plain.unitName, "After")).toContain("podman-user-wait-network-online");
      expect(yield* show(wired.unitName, "After")).not.toContain("podman-user-wait-network-online");
      expect((yield* stack.plan(deploy(false))).resources.Wired?.action).toBe("noop");

      // The setting is part of the file, so changing it updates the unit and leaves its neighbour alone.
      const plan = yield* stack.plan(deploy(true));
      expect(plan.resources.Wired?.action).toBe("update");
      expect(plan.resources.Plain?.action).toBe("noop");
      yield* stack.deploy(deploy(true));
      expect(yield* show(wired.unitName, "After")).toContain("podman-user-wait-network-online");

      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 180_000 },
);

test.provider(
  "restarts a container that reads a secret when the secret is rotated",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-rotate-${stack.stage}`.toLowerCase();

      const deploy = (value: string) =>
        Effect.gen(function* () {
          const password = yield* Quadlet.Secret("pw", { value: Redacted.make(value) });
          const app = yield* Quadlet.Container("app", {
            image: "docker.io/library/alpine:3",
            exec: STAYS_UP,
            secrets: [{ secret: password, type: "env", target: "DB_PASSWORD" }],
            container: { ContainerName: name },
            service: { TimeoutStartSec: "120" },
            scope: "user",
          });
          return { password, app };
        });

      yield* stack.destroy();

      yield* stack.deploy(deploy("one"));
      const before = yield* podmanInspect(name);
      expect((yield* run(["podman", "exec", name, "printenv", "DB_PASSWORD"])).stdout).toBe("one");
      expect((yield* stack.plan(deploy("one"))).resources.app?.action).toBe("noop");

      // The container only reads its secrets at start: a new value must restart it.
      expect((yield* stack.plan(deploy("two"))).resources.app?.action).toBe("update");
      yield* stack.deploy(deploy("two"));
      const after = yield* podmanInspect(name);
      expect(after.Id).not.toBe(before.Id);
      expect((yield* run(["podman", "exec", name, "printenv", "DB_PASSWORD"])).stdout).toBe("two");

      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 180_000 },
);

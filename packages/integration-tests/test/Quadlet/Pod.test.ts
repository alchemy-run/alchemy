import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  activeState,
  LONG_RUNNING,
  loadState,
  podmanExists,
  podmanPod,
  run,
  tags,
  userDirectory,
} from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const refusedWith = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as(undefined),
    Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
  );

test.provider(
  "creates a volume and a network, replaces the network on a change, refuses a volume change, and removes both",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const base = `alchemy-test-quadlet-objects-${stack.stage}`.toLowerCase();

      const deploy = (options: { subnet: string; label: string; volumeName?: string }) =>
        Effect.gen(function* () {
          const data = yield* Quadlet.Volume("Data", {
            name: `${base}-data`,
            volume: {
              Label: options.label,
              ...(options.volumeName ? { VolumeName: options.volumeName } : {}),
            },
            scope: "user",
          });
          const net = yield* Quadlet.Network("Net", {
            name: `${base}-net`,
            network: { Subnet: options.subnet },
            scope: "user",
          });
          return { data, net };
        });
      const initial = { subnet: "10.89.77.0/24", label: "stage=one" };

      yield* stack.destroy();

      const { data, net } = yield* stack.deploy(deploy(initial));
      expect(data.ref).toBe(`${base}-data.volume`);
      expect(data.unitName).toBe(`${base}-data-volume.service`);
      expect(net.unitName).toBe(`${base}-net-network.service`);
      // A volume's service ends `inactive` once it has run: the object is what matters.
      expect(yield* podmanExists("volume", data.objectName)).toBe(true);
      expect(yield* podmanExists("network", net.objectName)).toBe(true);
      expect((yield* stack.plan(deploy(initial))).resources.Net?.action).toBe("noop");

      // A network's options cannot be applied to the network that exists: it is replaced.
      expect(
        (yield* stack.plan(deploy({ ...initial, subnet: "10.89.78.0/24" }))).resources.Net?.action,
      ).toBe("replace");

      // A volume's options would need its data deleted: the plan fails and says why.
      const refusal = yield* refusedWith(stack.plan(deploy({ ...initial, label: "stage=two" })));
      expect(refusal).toContain("a replacement would delete its data");
      expect(refusal).toContain("Rename the volume");

      // The way out the error names works: a new VolumeName is a new volume, so the plan replaces.
      expect(
        (yield* stack.plan(deploy({ ...initial, volumeName: `${base}-renamed` }))).resources.Data
          ?.action,
      ).toBe("replace");

      yield* stack.destroy();
      expect(yield* podmanExists("volume", data.objectName)).toBe(false);
      expect(yield* podmanExists("network", net.objectName)).toBe(false);
      expect(yield* fs.exists(path.join(directory, `${base}-data.volume`))).toBe(false);
      expect(yield* fs.exists(path.join(directory, `${base}-net.network`))).toBe(false);
      expect(yield* loadState(data.unitName)).toBe("not-found");
    }),
  { tags: tags("network"), timeout: 120_000 },
);

test.provider(
  "joins containers to a pod and mounts a volume by reference, and tears them all down",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const base = `alchemy-test-quadlet-pod-${stack.stage}`.toLowerCase();

      const deploy = Effect.gen(function* () {
        const data = yield* Quadlet.Volume("Data", { name: `${base}-data`, scope: "user" });
        const pod = yield* Quadlet.Pod("Pod", { name: `${base}-pod`, scope: "user" });
        const app = yield* Quadlet.Container("App", {
          name: `${base}-app`,
          image: "docker.io/library/alpine:3",
          container: {
            Exec: LONG_RUNNING,
            Pod: pod.ref,
            Volume: [Output.interpolate`${data.ref}:/data`],
          },
          service: { TimeoutStartSec: "120" },
          scope: "user",
        });
        return { data, pod, app };
      });

      yield* stack.destroy();

      const { data, pod, app } = yield* stack.deploy(deploy);
      for (const unit of [pod.unitName, app.unitName]) {
        expect(yield* activeState(unit)).toBe("active");
      }
      expect(pod.unitName).toBe(`${base}-pod-pod.service`);
      expect(yield* podmanExists("volume", data.objectName)).toBe(true);
      expect(yield* podmanExists("pod", pod.objectName)).toBe(true);
      expect(yield* podmanExists("container", app.objectName)).toBe(true);

      // The container joined the pod, and its file refers to the others by name.
      const members = yield* run([
        "podman",
        "pod",
        "inspect",
        "--format",
        "{{range .Containers}}{{.Name}} {{end}}",
        pod.objectName,
      ]);
      expect(members.stdout).toContain(app.objectName);
      const file = yield* fs.readFileString(path.join(directory, `${base}-app.container`));
      expect(file).toContain(`Pod=${base}-pod.pod`);
      expect(file).toContain(`Volume=${base}-data.volume:/data`);
      expect((yield* stack.plan(deploy)).resources.App?.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* podmanExists("container", app.objectName)).toBe(false);
      expect(yield* podmanExists("pod", pod.objectName)).toBe(false);
      expect(yield* podmanExists("volume", data.objectName)).toBe(false);
      expect(yield* loadState(app.unitName)).toBe("not-found");
    }),
  { tags: tags("pod"), timeout: 180_000 },
);

// Attaching a container to a custom bridge network makes netavark create a veth
// pair, which needs the `veth` kernel module (`modprobe veth`) on the host.
test.provider(
  "starts a pod on a network it refers to by name",
  (stack) =>
    Effect.gen(function* () {
      // The pod name becomes its hostname (`systemd-<name>`), which Linux caps at 64 characters.
      const base = `aqd-attached-${stack.stage}`.toLowerCase();

      const deploy = Effect.gen(function* () {
        const net = yield* Quadlet.Network("Net", { name: `${base}-net`, scope: "user" });
        const pod = yield* Quadlet.Pod("Pod", {
          name: `${base}-pod`,
          pod: { Network: net.ref },
          scope: "user",
        });
        const app = yield* Quadlet.Container("App", {
          name: `${base}-app`,
          image: "docker.io/library/alpine:3",
          container: { Exec: LONG_RUNNING, Pod: pod.ref },
          service: { TimeoutStartSec: "120" },
          scope: "user",
        });
        return { net, pod, app };
      });

      yield* stack.destroy();

      const { net, pod, app } = yield* stack.deploy(deploy);
      for (const unit of [pod.unitName, app.unitName]) {
        expect(yield* activeState(unit)).toBe("active");
      }
      const networks = yield* run([
        "podman",
        "pod",
        "inspect",
        "--format",
        "{{range .InfraConfig.Networks}}{{.}} {{end}}",
        pod.objectName,
      ]);
      expect(networks.stdout).toContain(net.objectName);

      yield* stack.destroy();
      expect(yield* podmanExists("network", net.objectName)).toBe(false);
      expect(yield* podmanExists("pod", pod.objectName)).toBe(false);
    }),
  { tags: tags("network"), timeout: 180_000 },
);

// A pod's name is its hostname (`systemd-<name>`), and Linux caps hostnames at 64 characters.
test.provider(
  "keeps a pod name within the hostname limit",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const long = `aqd-long-${stack.stage}`.toLowerCase().slice(0, 60).padEnd(60, "x");
      const file = path.join(directory, `${long}.pod`);
      const pod = (hostname?: string) =>
        Quadlet.Pod("Pod", { name: long, scope: "user", ...(hostname ? { hostname } : {}) });

      yield* stack.destroy();

      // The engine plans a new resource without asking diff, so reconcile refuses before writing.
      const failure = yield* refusedWith(stack.deploy(pod()));
      expect(failure).toContain("QuadletPodNameError");
      expect(failure).toContain("hostname");
      expect(yield* fs.exists(file)).toBe(false);

      // A hostname replaces the pod name as the limit.
      const named = yield* stack.deploy(pod("app"));
      expect(yield* activeState(named.unitName)).toBe("active");
      yield* stack.destroy();

      // A generated name is cut to fit, however long the logical id is.
      const generated = yield* stack.deploy(
        Quadlet.Pod("AVeryLongLogicalIdThatWouldOtherwiseOverflowTheHostnameLimitOfThePod", {
          scope: "user",
        }),
      );
      expect(generated.objectName.length).toBeLessThanOrEqual(64);
      expect(yield* activeState(generated.unitName)).toBe("active");

      yield* stack.destroy();
      expect(yield* podmanExists("pod", generated.objectName)).toBe(false);
    }),
  { tags: tags("pod"), timeout: 180_000 },
);

test.provider(
  "applies the typed pod props to the pod Podman created",
  (stack) =>
    Effect.gen(function* () {
      // The pod name becomes its hostname (`systemd-<name>`), which Linux caps at 64 characters.
      const name = `aqd-typed-${stack.stage}`.toLowerCase();

      const deploy = (exitPolicy: "stop" | "continue") =>
        Quadlet.Pod("Pod", {
          name,
          networks: ["host"],
          exitPolicy,
          shmSize: "64m",
          stopTimeout: 15,
          addHosts: { db: "10.0.0.5" },
          labels: { "acme.tier": "web" },
          scope: "user",
        });

      yield* stack.destroy();

      const pod = yield* stack.deploy(deploy("continue"));
      expect(yield* activeState(pod.unitName)).toBe("active");
      const created = yield* podmanPod(pod.objectName);
      expect(created?.ExitPolicy).toBe("continue");
      expect(created?.Labels?.["acme.tier"]).toBe("web");
      expect(created?.InfraConfig.HostAdd).toContain("db:10.0.0.5");
      expect((yield* stack.plan(deploy("continue"))).resources.Pod?.action).toBe("noop");

      // A pod's settings are read when it is created: a change recreates it.
      yield* stack.deploy(deploy("stop"));
      expect((yield* podmanPod(pod.objectName))?.ExitPolicy).toBe("stop");

      yield* stack.destroy();
      expect(yield* podmanExists("pod", pod.objectName)).toBe(false);
    }),
  { tags: tags("pod"), timeout: 180_000 },
);

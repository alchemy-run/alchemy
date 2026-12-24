import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm, publishedUrl } from "../Docker/Runtime.ts";
import {
  checkRunnerState,
  conformanceTests,
  hostedConfig,
  get,
  waitForReady,
} from "./conformance.ts";
import { Postgres } from "./fixtures/docker-url/cluster.ts";
import UrlFront from "./fixtures/docker-url/front.ts";
import Front from "./fixtures/docker/front.ts";
import { Lives } from "./fixtures/docker/index.ts";
import { scheduledConformanceTests } from "./scheduled-conformance.ts";
import { workflowConformanceTests } from "./workflow-conformance.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Cluster.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClusterDocker", import.meta.url);
const urlStack = Core.scratchStack(testOptions, "ClusterDockerUrl", import.meta.url);

// The front's port is one Swarm picks, read from the deploy.
let baseUrl = "";
// The labels Alchemy puts on the shared stack's Swarm services.
let stackLabels: ReadonlyArray<string> = [];

// The Effect Cluster conformance cases, against entities on two local Docker
// runners coordinating through Postgres, called from a Docker service through
// the gateway.
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on Docker",
  { tags: ["provider:cluster", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const outputs = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const front = yield* Front;
            const { name, stage } = yield* Stack;
            return { front: front.name, ports: front.ports, stack: name, stage };
          }).pipe(Effect.provide(Lives), Effect.provide(hostedConfig)),
        );
        expect(outputs.front).toBeTruthy();
        baseUrl = publishedUrl(outputs.ports);
        stackLabels = [`alchemy::stack=${outputs.stack}`, `alchemy::stage=${outputs.stage}`];
        yield* waitForReady(baseUrl);
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 300_000 });

    test(
      "runner inputs keep hosted configuration and cluster credentials redacted",
      checkRunnerState(sharedStack, ["DefaultPool"], "environment"),
    );

    conformanceTests(test as never, { stack: sharedStack, baseUrl: () => baseUrl, kind: "local" });
    workflowConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "local" });
    scheduledConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "local" });

    test(
      "an entity declared inline answers its callers",
      Effect.gen(function* () {
        expect((yield* get(`${baseUrl}/echo/hi`)).value).toBe("echo hi");
      }),
      { timeout: 120_000 },
    );

    // Last: it redeploys the stack. Each deploy bundles each pool's program
    // once, however many of its resources read it, in the plan and in apply.
    test(
      "a pool redeployed again and again bundles its program once per deploy",
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = path.resolve(".alchemy", "cluster");
        for (let i = 0; i < 3; i++) {
          // Every bundle writes its pool's directory anew: count the
          // directories each pool's path held during the deploy.
          const seen = new Map<string, Set<bigint>>();
          const sampler = yield* Effect.gen(function* () {
            for (const entry of yield* fs.readDirectory(root)) {
              const info = yield* fs.stat(path.join(root, entry)).pipe(Effect.option);
              if (Option.isSome(info) && Option.isSome(info.value.ino)) {
                const inodes = seen.get(entry) ?? new Set<bigint>();
                inodes.add(info.value.ino.value);
                seen.set(entry, inodes);
              }
            }
          }).pipe(Effect.repeat(Schedule.spaced("10 millis")), Effect.forkChild);
          yield* Effect.sleep("100 millis");
          const before = new Map([...seen].map(([entry, inodes]) => [entry, inodes.size]));
          yield* sharedStack.deploy(
            Effect.gen(function* () {
              const front = yield* Front;
              return { front: front.name };
            }).pipe(Effect.provide(Lives), Effect.provide(hostedConfig)),
          );
          yield* Fiber.interrupt(sampler);
          const bundles = [...seen].map(
            ([entry, inodes]) => inodes.size - (before.get(entry) ?? 0),
          );
          expect(bundles.length).toBeGreaterThan(0);
          for (const count of bundles) expect(count).toBeLessThanOrEqual(1);
        }
        expect((yield* get(`${baseUrl}/echo/again`)).value).toBe("echo again");
      }),
      { timeout: 600_000, exclusive: true },
    );

    // Swarm stops a task with SIGTERM, then SIGKILL after its grace period.
    // A runner that ignored the signal was killed (exit 137) and left its
    // registration behind for the other runners to time out.
    test(
      "a runner Swarm stops unregisters and exits cleanly",
      Effect.gen(function* () {
        const docker = yield* Docker.Docker;
        const task = Effect.fn(function* (id: string) {
          const filters = [...stackLabels, `alchemy::id=${id}`].flatMap((label) => [
            "--filter",
            `label=${label}`,
          ]);
          const service = (yield* docker.run([
            ...["service", "ls", "--format", "{{.Name}}"],
            ...filters,
          ])).stdout;
          expect(service).toBeTruthy();
          const containers = (yield* docker.run([
            "ps",
            "-q",
            "--filter",
            `label=com.docker.swarm.service.name=${service}`,
          ])).stdout.split("\n");
          expect(containers[0]).toBeTruthy();
          return containers[0]!;
        });
        const db = yield* task("ClusterPostgres");
        const runner = yield* task("DefaultPool");
        const addresses = docker
          .run([
            ...["exec", db, "psql", "-U", "postgres", "-d", "cluster", "-XAtc"],
            "SELECT address FROM cluster_runners",
          ])
          .pipe(Effect.map(({ stdout }) => stdout.split("\n")));
        const ips = (yield* docker.run([
          "inspect",
          "-f",
          "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
          runner,
        ])).stdout
          .split(" ")
          .filter(Boolean);
        const registered = (rows: ReadonlyArray<string>) =>
          rows.some((address) => ips.some((ip) => address.startsWith(`${ip}:`)));
        expect(registered(yield* addresses)).toBe(true);

        yield* docker.container.stop(runner);
        expect((yield* docker.run(["wait", runner])).stdout).toBe("0");
        expect((yield* docker.run(["logs", runner])).stdout).toContain(
          "Effect Cluster runner completed.",
        );
        expect(registered(yield* addresses)).toBe(false);

        // Swarm replaces the task; the pool serves again.
        expect(
          (yield* get(`${baseUrl}/echo/back`).pipe(
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
          )).value,
        ).toBe("echo back");
      }).pipe(Effect.provide(Docker.DockerLive)),
      { timeout: 180_000, exclusive: true },
    );

    test(
      "a workflow declared inline runs",
      Effect.gen(function* () {
        expect((yield* get(`${baseUrl}/shout/hey`)).value).toBe("HEY");
      }),
      { timeout: 120_000 },
    );
  },
);

// A pool given a database by URL (`Cluster.Database.fromUrl`), which is on no
// Docker network: the runners join the network Postgres is on (#3437).
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on Docker with a database by URL",
  { tags: ["provider:cluster", "provider:docker", "local"] },
  () => {
    test(
      "a pool runs entities on a database given by URL",
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        yield* urlStack.destroy();
        const { ports } = yield* urlStack.deploy(
          Effect.gen(function* () {
            yield* Postgres;
            const front = yield* UrlFront;
            return { front: front.name, ports: front.ports };
          }),
        );
        const response = yield* get(`${publishedUrl(ports)}/echo/hi`).pipe(
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 24 }),
        );
        expect(response.value).toBe("echo hi");
        yield* urlStack.destroy();
      }),
      { timeout: 600_000 },
    );
  },
);

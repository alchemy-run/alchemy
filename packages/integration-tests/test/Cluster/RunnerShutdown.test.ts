import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Bundle from "alchemy/Bundle/Bundle";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Docker.providers() });

test.provider(
  "SIGTERM unregisters the runner and releases its shards before exit",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const docker = yield* Docker.Docker;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cluster-shutdown-" });
      const input = yield* path.fromFileUrl(
        new URL("./fixtures/shutdown-runner.ts", import.meta.url),
      );
      yield* Bundle.build(
        { input, platform: "node", resolve: { conditionNames: [...Bundle.NODE_CONDITION_NAMES] } },
        { dir, format: "esm", entryFileNames: "runner.mjs", codeSplitting: false },
      );

      const { db, runner } = yield* stack.deploy(
        Effect.gen(function* () {
          const network = yield* Docker.Network("Cluster", { internal: true });
          const postgres = yield* Docker.Container("Postgres", {
            image: "postgres:17-alpine",
            environment: { POSTGRES_PASSWORD: "shutdown" },
            networks: [{ name: network.name, aliases: ["postgres"] }],
            start: true,
          });
          const worker = yield* Docker.Container("Runner", {
            image: "node:26-slim",
            entrypoint: "node",
            command: ["/runner.mjs"],
            environment: {
              ALCHEMY_STACK_NAME: "runner-shutdown",
              ALCHEMY_STAGE: "test",
              ALCHEMY_PHASE: "runtime",
              CLUSTER_DATABASE_URL: "postgres://postgres:shutdown@postgres:5432/postgres",
            },
            networks: [{ name: network.name }],
            stopTimeout: "30 seconds",
            start: false,
          });
          return { db: postgres.name, runner: worker.name };
        }),
      );
      yield* docker.run(["cp", path.join(dir, "runner.mjs"), `${runner}:/runner.mjs`]);
      // The image's temporary initialization server only accepts Unix socket connections.
      yield* docker
        .run(["exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"])
        .pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }));
      yield* docker.container.start(runner);

      const psql = ["exec", db, "psql", "-U", "postgres", "-XAtc"];
      const locks = docker.run([
        ...psql,
        "SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 2)",
      ]);
      const registrations = docker.run([...psql, "SELECT count(*) FROM cluster_runners"]);
      const acquired = yield* locks.pipe(
        Effect.repeat({
          schedule: Schedule.exponential("100 millis"),
          times: 7,
          until: ({ stdout }) => stdout === "t",
        }),
      );
      expect(acquired.stdout).toBe("t");
      expect((yield* registrations).stdout).toBe("1");

      yield* docker.container.stop(runner);
      expect((yield* docker.run(["wait", runner])).stdout).toBe("0");
      expect((yield* docker.run(["logs", runner])).stdout).toContain("runner finalized");
      // A killed process loses its session locks too, but leaves its registration behind.
      expect((yield* registrations).stdout).toBe("0");
      expect((yield* locks).stdout).toBe("f");
      yield* stack.destroy();
    }).pipe(Effect.scoped),
  { tags: ["provider:cluster", "provider:docker", "local"], timeout: 90_000 },
);

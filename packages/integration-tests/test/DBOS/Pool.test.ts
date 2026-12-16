import * as DBOS from "@alchemy.run/dbos";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Docker.providers() });

const database = Effect.gen(function* () {
  const network = yield* Docker.Network("Network");
  const db = yield* Docker.Container("Postgres", {
    image: "postgres:17-alpine",
    environment: { POSTGRES_PASSWORD: "dbos" },
    networks: [{ name: network.name, aliases: ["postgres"] }],
    ports: [{ internal: 5432, external: 0, hostIp: "127.0.0.1" }],
    start: true,
  });
  return { db, network };
});

test.provider(
  "runs a DBOS workflow on each slot and keeps executor identities across deployments",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const docker = yield* Docker.Docker;
      const path = yield* Path.Path;
      // Mount just the worker bundle, not the checkout or host dependencies.
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "dbos-worker-" });
      yield* Effect.tryPromise(() =>
        Bun.build({
          entrypoints: [path.join(import.meta.dirname, "fixtures", "pool.ts")],
          target: "node",
          outdir: dir,
          naming: "pool.mjs",
          external: ["pg-native", "winston", "winston-transport", "@opentelemetry/*"],
        }),
      );
      const { db } = yield* stack.deploy(database);
      const application = { name: "orders", systemDatabaseSchemaName: "orders" };
      const local = {
        ...application,
        systemDatabaseUrl: Redacted.make(
          `postgres://postgres:dbos@127.0.0.1:${db.ports["5432/tcp"]}/postgres`,
        ),
      };
      yield* DBOS.migrate(local).pipe(
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 8 }),
      );
      const client = yield* DBOS.makeClient(local);
      // Give each slot a queue so both processes must actually execute work.
      for (const queue of ["Worker-0", "Worker-1"])
        yield* Effect.tryPromise(() => client.registerQueue(queue));

      const deploy = (version: string, replicas: number) =>
        stack.deploy(
          Effect.gen(function* () {
            const { network } = yield* database;
            return yield* DBOS.Pool(
              "Worker",
              {
                application: {
                  ...application,
                  systemDatabaseUrl: Redacted.make(
                    "postgres://postgres:dbos@postgres:5432/postgres",
                  ),
                },
                version,
                replicas,
              },
              ({ id, environment }) =>
                Docker.Container(id, {
                  image:
                    "node:24.20.0-trixie-slim@sha256:50c3b2f6988dfc307b86e5301d69611af31f4789bdf232863b07d3b02fe55ae0",
                  command: ["node", "/app/pool.mjs"],
                  networks: [{ name: network.name }],
                  environment: { ...environment, QUEUE_NAME: id },
                  mounts: [{ type: "bind", source: dir, target: "/app", readOnly: true }],
                  start: true,
                  stopTimeout: "20 seconds",
                }),
            );
          }),
        );

      const identify = (queueName: string, appVersion: string) =>
        Effect.tryPromise(async () => {
          const handle = await client.enqueue({
            queueName,
            appVersion,
            workflowName: "IdentifyWorker",
          });
          return client.getResult(handle.workflowID, { timeoutSeconds: 20 });
        });

      const [first] = yield* deploy("v1", 1);
      const prefix = `${stack.name}/${stack.stage}/Worker`;
      expect(yield* identify("Worker-0", "v1")).toEqual({ executor: `${prefix}/0`, version: "v1" });
      const [same, added] = yield* deploy("v1", 2);
      expect(same.id).toBe(first.id);
      expect(yield* identify("Worker-1", "v1")).toEqual({ executor: `${prefix}/1`, version: "v1" });
      // A SIGTERM must let an in-flight step finish before releasing its services.
      const draining = yield* Effect.tryPromise(() =>
        client.enqueue({ queueName: "Worker-1", workflowName: "IdentifyWorker" }, true),
      );
      expect(
        yield* Effect.tryPromise(() =>
          client.getEvent(draining.workflowID, "started", { timeoutSeconds: 10 }),
        ),
      ).toBe(true);
      yield* docker.container.stop(added.id);
      expect(
        yield* Effect.tryPromise(() =>
          client.getResult(draining.workflowID, { timeoutSeconds: 5 }),
        ),
      ).toEqual({
        executor: `${prefix}/1`,
        version: "v1",
      });
      const [updated] = yield* deploy("v2", 1);
      expect(updated.id).not.toBe(first.id);
      expect(yield* identify("Worker-0", "v2")).toEqual({ executor: `${prefix}/0`, version: "v2" });
      expect((yield* docker.container.inspect(added.id).pipe(Effect.flip)).reason._tag).toBe(
        "NotFound",
      );
      yield* stack.destroy();
      expect((yield* docker.container.inspect(updated.id).pipe(Effect.flip)).reason._tag).toBe(
        "NotFound",
      );
    }),
  { timeout: 120_000, tags: ["provider:dbos", "provider:docker", "local"] },
);

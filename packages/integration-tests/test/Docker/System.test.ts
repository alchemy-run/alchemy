import { Docker, DockerLive, dockerLive } from "@alchemy.run/docker";
import { dockerTargetArgs } from "@alchemy.run/docker/Docker";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as TestClock from "effect/testing/TestClock";
import { findAvailablePort, tlsEngine } from "./Runtime.ts";

const describe = layer(Layer.provideMerge(DockerLive, NodeServices.layer));

const tags = ["provider:docker", "provider:docker:system", "local"];
const unitTags = [...tags, "unit"];

const startDind = Effect.fn(function* (port: number) {
  const docker = yield* Docker;
  const host = `tcp://127.0.0.1:${port}`;
  const { stdout } = yield* docker.run([
    "run",
    "-d",
    "--privileged",
    "-e",
    "DOCKER_TLS_CERTDIR=",
    "-p",
    `127.0.0.1:${port}:2375`,
    "docker:29-dind",
  ]);
  const id = stdout.trim();
  yield* Effect.addFinalizer(() => docker.run(["rm", "-f", "-v", id]).pipe(Effect.ignore));
  yield* docker
    .run([...dockerTargetArgs({ host }), "info", "--format", "{{.ServerVersion}}"])
    .pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }));
  return { id, host };
});

const fakeCli = (stdout: string, stderr = "", exitCode = 0) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const native = yield* ChildProcessSpawner.ChildProcessSpawner;
      const script = [
        `process.stdout.write(${JSON.stringify(stdout)});`,
        `process.stderr.write(${JSON.stringify(stderr)});`,
        `process.exitCode = ${exitCode};`,
      ].join("\n");
      return ChildProcessSpawner.make(() =>
        native.spawn(
          ChildProcess.make(process.execPath, ["-e", script], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }),
        ),
      );
    }),
  );

const systemInfoWith = (stdout: string, stderr = "", exitCode = 0) =>
  Effect.gen(function* () {
    const docker = yield* Docker;
    return yield* docker.system.info();
  }).pipe(
    Effect.provide(dockerLive().pipe(Layer.provide(fakeCli(stdout, stderr, exitCode)))),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
  );

describe("Docker.system", (it) => {
  it.effect(
    "reads the daemon ID from the default engine",
    () =>
      Effect.gen(function* () {
        const docker = yield* Docker;
        const info: Docker.SystemInfo = yield* docker.system.info();
        const raw = (yield* docker.run(["info", "--format", "{{.ID}}"])).stdout;
        expect(raw.length).toBeGreaterThan(0);
        expect(info.ID).toBe(raw);
        expect(Object.keys(info)).toEqual(["ID"]);
        const swarm = yield* docker.swarm.info();
        expect(info.ID).not.toBe(swarm.NodeID);
        expect(info.ID).not.toBe(swarm.Cluster?.ID);
      }),
    { tags },
  );

  it.effect(
    "reads the daemon ID through a named context",
    () =>
      Effect.gen(function* () {
        const docker = yield* Docker;
        const port = yield* findAvailablePort();
        const contextName = `alchemy-test-system-info-${port}`;
        yield* Effect.addFinalizer(() =>
          docker.context.remove(contextName, true).pipe(Effect.ignore),
        );
        yield* docker.context.remove(contextName, true).pipe(Effect.ignore);
        const { host } = yield* startDind(port);
        yield* docker.context.create({ name: contextName, docker: `host=${host}` });

        const defaultInfo = yield* docker.system.info();
        const contextInfo = yield* docker.system.info(contextName);
        const directInfo = yield* docker.system.info({ host });
        const raw = (yield* docker.run(["--context", contextName, "info", "--format", "{{.ID}}"]))
          .stdout;

        expect(raw.length).toBeGreaterThan(0);
        expect(contextInfo.ID).toBe(raw);
        expect(directInfo.ID).toBe(contextInfo.ID);
        expect(contextInfo.ID).not.toBe(defaultInfo.ID);
      }).pipe(TestClock.withLive),
    { tags, timeout: 120_000 },
  );

  it.effect(
    "reads the daemon ID from an explicit host with TLS",
    () =>
      Effect.gen(function* () {
        const docker = yield* Docker;
        const engine = yield* tlsEngine();
        const target = {
          host: engine.host,
          ca: engine.ca,
          cert: engine.cert,
          key: engine.key,
        };
        const info = yield* docker.system.info(target);
        const raw = (yield* docker.run([
          ...dockerTargetArgs(target),
          "info",
          "--format",
          "{{.ID}}",
        ])).stdout;
        expect(raw.length).toBeGreaterThan(0);
        expect(info.ID).toBe(raw);
        const defaultInfo = yield* docker.system.info();
        expect(info.ID).not.toBe(defaultInfo.ID);
      }).pipe(TestClock.withLive),
    { tags, timeout: 120_000 },
  );

  it.effect(
    "fails with PlatformError Unknown when the host is unavailable",
    () =>
      Effect.gen(function* () {
        const docker = yield* Docker;
        const error = yield* docker.system
          .info({ host: "unix:///tmp/alchemy-test-missing-4870.sock" })
          .pipe(Effect.flip);
        expect(error._tag).toBe("PlatformError");
        expect(error.reason._tag).toBe("Unknown");
        expect(error.reason._tag).not.toBe("NotFound");
      }),
    { tags },
  );

  it.effect(
    "fails with PlatformError Unknown when the named context is missing",
    () =>
      Effect.gen(function* () {
        const docker = yield* Docker;
        const error = yield* docker.system
          .info("alchemy-test-missing-context-4870")
          .pipe(Effect.flip);
        expect(error._tag).toBe("PlatformError");
        expect(error.reason._tag).toBe("Unknown");
        expect(error.reason._tag).not.toBe("NotFound");
      }),
    { tags },
  );

  it.effect(
    "observes a new daemon ID for the same context after the daemon is replaced",
    () =>
      Effect.gen(function* () {
        const docker = yield* Docker;
        const port = yield* findAvailablePort();
        const contextName = `alchemy-test-system-info-restart-${port}`;
        yield* Effect.addFinalizer(() =>
          docker.context.remove(contextName, true).pipe(Effect.ignore),
        );
        yield* docker.context.remove(contextName, true).pipe(Effect.ignore);

        const first = yield* startDind(port);
        yield* docker.context.create({ name: contextName, docker: `host=${first.host}` });

        const firstInfo = yield* docker.system.info(contextName);
        const firstRaw = (yield* docker.run([
          "--context",
          contextName,
          "info",
          "--format",
          "{{.ID}}",
        ])).stdout;
        expect(firstRaw.length).toBeGreaterThan(0);
        expect(firstInfo.ID).toBe(firstRaw);

        yield* docker.run(["rm", "-f", "-v", first.id]);

        const second = yield* startDind(port);
        expect(second.id).not.toBe(first.id);

        const secondInfo = yield* docker.system.info(contextName);
        const secondRaw = (yield* docker.run([
          "--context",
          contextName,
          "info",
          "--format",
          "{{.ID}}",
        ])).stdout;
        expect(secondRaw.length).toBeGreaterThan(0);
        expect(secondInfo.ID).toBe(secondRaw);
        expect(secondInfo.ID).not.toBe(firstInfo.ID);

        const inspected = yield* docker.context.inspect(contextName);
        expect(inspected.Endpoints?.docker?.Host).toBe(first.host);
      }).pipe(TestClock.withLive),
    { tags, timeout: 180_000 },
  );

  it.effect(
    "reports absent, null, or whitespace IDs as undefined",
    () =>
      Effect.gen(function* () {
        for (const stdout of ['""', "null", '"   "']) {
          const info: Docker.SystemInfo = yield* systemInfoWith(stdout);
          expect(info.ID).toBeUndefined();
          expect(Object.keys(info)).toEqual([]);
        }
        const info: Docker.SystemInfo = yield* systemInfoWith('"daemon-123"');
        expect(info.ID).toBe("daemon-123");
        expect(Object.keys(info)).toEqual(["ID"]);
        const opaque: Docker.SystemInfo = yield* systemInfoWith('" daemon-123 "');
        expect(opaque.ID).toBe(" daemon-123 ");
        expect(Object.keys(opaque)).toEqual(["ID"]);
      }),
    { tags: unitTags },
  );

  it.effect(
    "rejects malformed daemon info output with InvalidData",
    () =>
      Effect.gen(function* () {
        for (const stdout of ["not-json-SECRET_SENTINEL", "", '{"ID":"abc"}', "123", "true"]) {
          const error = yield* systemInfoWith(stdout).pipe(Effect.flip);
          expect(error._tag).toBe("PlatformError");
          expect(error.reason._tag).toBe("InvalidData");
          const serialized = yield* Effect.sync(() => JSON.stringify(error));
          expect(serialized).not.toContain("SECRET_SENTINEL");
        }
      }),
    { tags: unitTags },
  );

  it.effect(
    "fails with Unknown when the CLI reports a daemon error with an empty ID",
    () =>
      Effect.gen(function* () {
        const error = yield* systemInfoWith('""', "Error response from daemon: boom").pipe(
          Effect.flip,
        );
        expect(error._tag).toBe("PlatformError");
        expect(error.reason._tag).toBe("Unknown");
        expect(error.reason.description).toContain("boom");

        const withId = yield* systemInfoWith('"abc"', "Error response from daemon: boom");
        expect(withId).toEqual({ ID: "abc" });

        const warning = yield* systemInfoWith('""', "WARNING: warn");
        expect(warning).toEqual({});
        expect(Object.keys(warning)).toEqual([]);
      }),
    { tags: unitTags },
  );
});

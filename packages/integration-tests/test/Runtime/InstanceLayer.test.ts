import { describe, expect, it } from "@alchemy.run/test";
import { findAvailablePort, nodeLoaderArgs } from "alchemy/Util/Node";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const services = Layer.mergeAll(PlatformServices, FetchHttpClient.layer);

/** Run the fixture as a deployed process, with its Layer provided to one side. */
const spawnFixture = Effect.fn(function* (provideTo: "class" | "program") {
  const path = yield* Path.Path;
  const fixture = yield* path.fromFileUrl(new URL("./fixtures/instance-layer.ts", import.meta.url));
  const port = yield* findAvailablePort();
  const args = yield* Effect.sync(() => nodeLoaderArgs(fixture));
  const handle = yield* ChildProcess.make("node", [...args, fixture], {
    env: {
      ALCHEMY_STACK_NAME: "instance-layer",
      ALCHEMY_STAGE: "test",
      ALCHEMY_FLY_SHUTDOWN_TIMEOUT_MS: "3000",
      PORT: String(port),
      PROVIDE_TO: provideTo,
    },
    extendEnv: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    killSignal: "SIGKILL",
  });
  const output: string[] = [];
  yield* Stream.merge(handle.stdout, handle.stderr).pipe(
    Stream.decodeText,
    Stream.runForEach((chunk) => Effect.sync(() => output.push(chunk))),
    Effect.forkScoped,
  );
  const client = yield* HttpClient.HttpClient;
  const refreshes = client.get(`http://127.0.0.1:${port}/`).pipe(
    Effect.flatMap((response) => response.text),
    Effect.map(Number),
  );
  // The first answer, once the process is listening.
  const first = yield* refreshes.pipe(
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 60 }),
    Effect.tapError(() => Effect.logError(output.join(""))),
  );
  return { handle, first, refreshes, output: () => output.join("") };
});

describe("a Layer's lifetime in a deployed runtime", { tags: ["local"] }, () => {
  it.live(
    "a Layer provided to the class runs until the instance shuts down",
    () =>
      Effect.gen(function* () {
        const fixture = yield* spawnFixture("class");
        yield* Effect.sleep("500 millis");
        expect(yield* fixture.refreshes).toBeGreaterThan(fixture.first);
        expect(fixture.output()).not.toContain("keys released");

        yield* Effect.sync(() => process.kill(fixture.handle.pid, "SIGTERM"));
        expect(yield* fixture.handle.exitCode).toBe(0);
        // The process can exit before its last output is read.
        const output = yield* Effect.sync(fixture.output).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("100 millis"),
            until: (text) => text.includes("keys released"),
            times: 20,
          }),
        );
        expect(output).toContain("keys released");
      }).pipe(Effect.scoped, Effect.provide(services)),
    { timeout: 40_000 },
  );

  it.live(
    "a Layer provided to the program is released once the program returns",
    () =>
      Effect.gen(function* () {
        const fixture = yield* spawnFixture("program");
        expect(fixture.output()).toContain("keys released");
        yield* Effect.sleep("500 millis");
        expect(yield* fixture.refreshes).toBe(fixture.first);
      }).pipe(Effect.scoped, Effect.provide(services)),
    { timeout: 40_000 },
  );
});

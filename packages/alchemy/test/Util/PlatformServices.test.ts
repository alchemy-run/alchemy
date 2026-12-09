import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Stream from "effect/Stream";
import { PlatformServices } from "@/Util/PlatformServices.ts";
import { nodePath, nodeSupportsDevMode } from "../nodeProbe.ts";

const fixture = fileURLToPath(new URL("./fixtures/stdio-teardown.ts", import.meta.url));

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(command, args, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      killSignal: "SIGTERM",
      forceKillAfter: "2 seconds",
    });
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText, Stream.mkString),
        child.stderr.pipe(Stream.decodeText, Stream.mkString),
        child.exitCode,
      ],
      { concurrency: 3 },
    );
    return { stdout, stderr, exitCode };
  }).pipe(Effect.scoped, Effect.provide(PlatformServices));

const fixtureCommand = (runtime: "bun" | "node", mode: string): [string, ...Array<string>] =>
  runtime === "node"
    ? [nodePath!, "--experimental-strip-types", fixture, mode]
    : ["bun", fixture, mode];

const runFixture = (runtime: "bun" | "node", mode: string) => {
  const [command, ...args] = fixtureCommand(runtime, mode);
  return run(command, args);
};

/**
 * The fixture as one command of a shell script that writes to the same
 * stdout and stderr after it, the way a deploy script runs `alchemy` and
 * then something else.
 */
const runFixtureThenWrite = (runtime: "bun" | "node") =>
  run("sh", [
    "-c",
    '"$@"; echo after-stdout; echo after-stderr >&2',
    "sh",
    ...fixtureCommand(runtime, "success"),
  ]);

describe("runMain piped output", { tags: ["unit", "local"] }, () => {
  for (const runtime of ["bun", "node"] as const) {
    // A piped stdout can be a socket the caller and its other commands
    // share. Shutting it down at exit kills the next writer with SIGPIPE.
    it.live.skipIf(process.platform === "win32" || (runtime === "node" && !nodeSupportsDevMode))(
      `${runtime} leaves stdout and stderr open for the command that runs next`,
      () =>
        Effect.gen(function* () {
          const { stdout, stderr, exitCode } = yield* runFixtureThenWrite(runtime);
          expect(stdout.endsWith('"end":"complete"}after-stdout\n')).toBe(true);
          expect(stderr.endsWith("stderr-completeafter-stderr\n")).toBe(true);
          expect(exitCode).toBe(0);
        }),
      { timeout: 20_000 },
    );
    for (const mode of ["success", "failure"] as const) {
      it.live.skipIf(runtime === "node" && !nodeSupportsDevMode)(
        `${runtime} flushes stdout and stderr before ${mode} exit`,
        () =>
          Effect.gen(function* () {
            const { stdout, stderr, exitCode } = yield* runFixture(runtime, mode);
            const parsed = JSON.parse(stdout) as { payload: string; end: string };
            expect(parsed.payload).toHaveLength(8 * 1024 * 1024);
            expect(parsed.end).toBe("complete");
            expect(stderr).toContain("stderr-complete");
            expect(exitCode).toBe(mode === "failure" ? 1 : 0);
          }),
        { timeout: 20_000 },
      );
    }
    for (const mode of ["ended", "destroyed"] as const) {
      it.live.skipIf(runtime === "node" && !nodeSupportsDevMode)(
        `${runtime} exits when stdout was ${mode} before teardown`,
        () =>
          Effect.gen(function* () {
            const { exitCode } = yield* runFixture(runtime, mode);
            expect(exitCode).toBe(0);
          }),
        { timeout: 15_000 },
      );
    }
  }
});

import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ToolboxProcessesHost from "./fixtures/toolbox-processes/host.ts";
import { ProcTarget, ServerPort } from "./fixtures/toolbox-processes/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: DaytonaV2.providers(),
});

// The host mints its ConnectSandbox key at deploy, which needs a signed-in profile.
const Stack = Alchemy.Stack(
  "DaytonaV2ToolboxProcessesStack",
  { providers: DaytonaV2.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* ProcTarget;
    const host = yield* ToolboxProcessesHost;
    return { url: host.url.as<string>() };
  }),
);

const host = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

/**
 * Call one host route. Routes start processes, so only the wait for the fresh
 * preview URL to serve is retried, never the route itself.
 */
const route = (path: string) =>
  Effect.gen(function* () {
    const { url } = yield* host;
    const client = yield* HttpClient.HttpClient;
    yield* HttpClient.filterStatusOk(client)
      .get(url)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));
    const response = yield* client.get(new URL(path, url).toString());
    const body = yield* response.text;
    if (response.status !== 200) {
      return yield* Effect.die(new Error(`${path} answered ${response.status}:\n${body}`));
    }
    return JSON.parse(body) as Record<string, unknown>;
  });

describe(
  "DaytonaV2 toolbox processes, PTYs, sessions and ports",
  { tags: ["provider:daytona-v2", "live"] },
  () => {
    test(
      "exec runs shell strings and argv, honors cwd and env, separates stdout from stderr, and times out typed",
      Effect.gen(function* () {
        const result = yield* route("/exec");
        expect(result.shell).toEqual({
          exitCode: 3,
          stdout: "out-line\n",
          stderr: "err-line\n",
          result: expect.stringContaining("out-line"),
        });
        expect((result.shell as { result: string }).result).toContain("err-line");
        expect(result.argv).toEqual({ exitCode: 0, stdout: "a b|$HOME|" });
        expect(result.cwd).toBe("/tmp");
        expect(result.env).toBe("probe-value");
        expect(result.timedOut).toBe(true);
        expect(result.timeoutMs).toBeLessThan(20_000);
      }),
      { timeout: 180_000 },
    );

    test(
      "start streams output by fd, takes stdin, waits for the exit code, and kills",
      Effect.gen(function* () {
        const result = yield* route("/start");
        expect(result.echoed).toEqual({ exitCode: 0, stdout: "ping-stdin\n", stderr: "" });
        expect(result.streamed).toMatchObject({
          exitCode: 4,
          stdout: "line1\nline2\nline3\n",
          stderr: "to-stderr\n",
        });
        expect((result.streamed as { chunks: number }).chunks).toBeGreaterThanOrEqual(2);
        expect(result.killed).toEqual({ exited: false, reason: "signaled", signal: "SIGKILL" });
        expect(result.ids).toBe(true);
      }),
      { timeout: 180_000 },
    );

    test(
      "pty.open runs typed commands, resizes the terminal, and is killed",
      Effect.gen(function* () {
        expect(yield* route("/pty")).toEqual({
          marker: true,
          resized: true,
          exit: { reason: "signaled", signal: "SIGKILL" },
          shortExit: { reason: "exited", exitCode: 7 },
        });
      }),
      { timeout: 180_000 },
    );

    test(
      "processes creates, gets by id and alias, lists by tag, reads and streams logs, signals, cleans up and kills by tag",
      Effect.gen(function* () {
        const result = yield* route("/processes");
        expect(result).toMatchObject({
          state: "running",
          kind: "exec",
          name: expect.stringContaining("-proc"),
          tag: expect.stringContaining("-tag"),
          aliasResolves: true,
          listedRunning: true,
          logs: { stdout: "direct-out\n", stderr: "direct-err\n" },
          exit: { reason: "signaled", signal: "SIGTERM" },
          listedTerminal: true,
          streamed: { stdout: "direct-out\n", last: "eof" },
          gone: true,
          group: { killedBoth: true, stillRunning: 0 },
        });
        expect((result.streamed as { events: string[] }).events).toContain("log");
      }),
      { timeout: 180_000 },
    );

    test(
      "an interpreter session keeps state between code runs and is deleted",
      Effect.gen(function* () {
        expect(yield* route("/sessions")).toMatchObject({
          kernel: "javascript",
          active: true,
          set: { reason: "exited" },
          read: { reason: "exited", stdout: "42" },
          members: true,
          listed: true,
          gone: true,
        });
      }),
      { timeout: 180_000 },
    );

    test(
      "a started server's port is listed, waited for by port and by command, and reached through getTcpPort",
      Effect.gen(function* () {
        expect(yield* route("/ports")).toEqual({
          listed: true,
          inUse: true,
          commandReady: true,
          notReady: true,
          previewPort: ServerPort,
          previewUrl: true,
          fetched: { status: 200, body: "pong:/hello?x=1" },
          released: true,
        });
      }),
      { timeout: 180_000 },
    );
  },
);

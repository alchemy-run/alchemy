import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Gateway from "alchemy/Gateway";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Sandbox from "alchemy/Sandbox";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { fxName, NodeImage } from "../bindings/resources.ts";
import { ProcTarget, ServerPort } from "./resources.ts";

const decoder = new TextDecoder();

/** stdout and stderr of a process's output chunks. */
const split = (chunks: ReadonlyArray<Sandbox.ProcessOutput>) => ({
  stdout: chunks
    .filter((c) => c.fd === "stdout")
    .map((c) => decoder.decode(c.data))
    .join(""),
  stderr: chunks
    .filter((c) => c.fd === "stderr")
    .map((c) => decoder.decode(c.data))
    .join(""),
});

/** The text of the log frames on one channel. */
const channel = (
  frames: ReadonlyArray<{ readonly channel: string; readonly data: string }>,
  name: string,
) =>
  frames
    .filter((f) => f.channel === name)
    .map((f) => f.data)
    .join("");

/**
 * A deployed host driving the toolbox's processes, PTYs, interpreter sessions
 * and ports on `ProcTarget` through its `ConnectSandbox` handle, one route per
 * behavior. Every process or session a route starts is killed or deleted when
 * the route ends, pass or fail.
 */
export default class ToolboxProcessesHost extends DaytonaV2.Sandbox<ToolboxProcessesHost>()(
  "ToolboxProcessesHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const target = yield* DaytonaV2.ConnectSandbox(ProcTarget);

    const ignoreKill = (proc: DaytonaV2.SandboxProcess) => proc.kill("SIGKILL").pipe(Effect.ignore);

    /** Signal and delete a process record created through `processes`, ignoring a gone one. */
    const cleanup = (id: string) =>
      target.processes
        .signalProcess({ id, signal: "SIGKILL" })
        .pipe(
          Effect.ignore,
          Effect.andThen(target.processes.cleanupProcess({ id }).pipe(Effect.ignore)),
        );

    const routes: Record<string, Effect.Effect<object, unknown, RuntimeContext | Scope.Scope>> = {
      // `exec`: shell and argv forms, cwd, env, exit codes, stdout vs stderr, timeout.
      "/exec": Effect.gen(function* () {
        const shell = yield* target.exec("echo out-line; echo err-line >&2; exit 3");
        // argv runs without a shell: nothing is split or expanded.
        const argv = yield* target.exec(["printf", "%s|", "a b", "$HOME"]);
        const cwd = yield* target.exec("pwd", { cwd: "/tmp" });
        const env = yield* target.exec("echo $PROBE_VAR", { env: { PROBE_VAR: "probe-value" } });
        const started = yield* Clock.currentTimeMillis;
        const timedOut = yield* target.exec("sleep 30", { timeout: "2 seconds" }).pipe(
          Effect.as(false),
          Effect.catchTag("DaytonaV2.ProcessTimedOut", () => Effect.succeed(true)),
        );
        const timeoutMs = (yield* Clock.currentTimeMillis) - started;
        return {
          shell: {
            exitCode: shell.exitCode,
            stdout: shell.stdout,
            stderr: shell.stderr,
            result: shell.result,
          },
          argv: { exitCode: argv.exitCode, stdout: argv.stdout },
          cwd: cwd.stdout.trim(),
          env: env.stdout.trim(),
          timedOut,
          timeoutMs,
        };
      }),

      // `start`: stdin echo, streamed output split by fd, wait, kill.
      "/start": Effect.gen(function* () {
        const echo = yield* target.start("head -n1");
        const echoed = yield* Effect.gen(function* () {
          yield* echo.write("ping-stdin\n");
          const exit = yield* echo.wait;
          const output = yield* Stream.runCollect(echo.output).pipe(Effect.timeout("20 seconds"));
          return { exitCode: exit.exitCode, ...split(output) };
        }).pipe(Effect.ensuring(ignoreKill(echo)));

        const lines = yield* target.start(
          "for i in 1 2 3; do echo line$i; sleep 0.3; done; echo to-stderr >&2; exit 4",
        );
        const streamed = yield* Effect.gen(function* () {
          const output = yield* Stream.runCollect(lines.output).pipe(Effect.timeout("20 seconds"));
          const exit = yield* lines.wait;
          return { exitCode: exit.exitCode, chunks: output.length, ...split(output) };
        }).pipe(Effect.ensuring(ignoreKill(lines)));

        const sleeper = yield* target.start("sleep 60");
        const killed = yield* Effect.gen(function* () {
          yield* sleeper.kill("SIGKILL");
          return yield* sleeper.wait.pipe(
            Effect.map((exit) => ({ exited: true, exitCode: exit.exitCode }) as const),
            Effect.catchTag("DaytonaV2.ProcessTerminated", (e) =>
              Effect.succeed({
                exited: false,
                reason: e.reason,
                signal: e.signal ?? null,
              } as const),
            ),
          );
        }).pipe(Effect.ensuring(ignoreKill(sleeper)));

        return { echoed, streamed, killed, ids: echo.id !== lines.id };
      }),

      // `pty.open`: type a command, read until a marker, resize, kill and wait.
      "/pty": Effect.gen(function* () {
        const conn = yield* target.pty.open({ cols: 80, rows: 24 });
        return yield* Effect.gen(function* () {
          const buffer = yield* Ref.make("");
          yield* Stream.runForEach(conn.output, (bytes) =>
            Ref.update(buffer, (s) => s + decoder.decode(bytes, { stream: true })),
          ).pipe(Effect.ignore, Effect.forkScoped);
          const until = (marker: string) =>
            Ref.get(buffer).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("200 millis"),
                until: (s) => s.includes(marker),
                times: 75,
              }),
              Effect.map((s) => s.includes(marker)),
            );
          // The typed line echoes as `MARK$((40+2))`; only the shell's output reads `MARK42`.
          yield* conn.write("echo MARK$((40+2))\n");
          const marker = yield* until("MARK42");
          yield* conn.resize({ cols: 120, rows: 40 });
          yield* conn.write("stty size\n");
          const resized = yield* until("40 120");
          yield* conn.kill;
          const exit = yield* conn.wait;

          const short = yield* target.pty.open({ command: ["sh", "-c", "exit 7"] });
          const shortExit = yield* short.wait.pipe(Effect.ensuring(short.kill.pipe(Effect.ignore)));
          return {
            marker,
            resized,
            exit: { reason: exit.reason ?? null, signal: exit.signal ?? null },
            shortExit: { reason: shortExit.reason ?? null, exitCode: shortExit.exitCode ?? null },
          };
        }).pipe(Effect.ensuring(conn.kill.pipe(Effect.ignore)));
      }),

      // The `processes` module's own operations, by id, alias and tag.
      "/processes": Effect.gen(function* () {
        const name = fxName(stage, "proc");
        const tag = fxName(stage, "tag");
        const created = yield* target.processes.createProcess({
          kind: "exec",
          shellCommand: "echo direct-out; echo direct-err >&2; sleep 60",
          name,
          tag,
          keepLogs: "until_cleanup",
        });
        const id = created.id;
        const observed = yield* Effect.gen(function* () {
          const byId = yield* target.processes.getProcess({ id });
          const byName = yield* target.processes.getProcess({ id: name });
          const running = yield* target.processes.listProcesses({ tag, state: "running" });
          const logs = yield* target.processes.getProcessLogs({ id }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (page) => channel(page.frames, "stderr").includes("direct-err"),
              times: 20,
            }),
          );
          yield* target.processes.signalProcess({ id, signal: "SIGTERM" });
          const exit = yield* target.processes.waitProcess({ id, timeoutMs: 15_000 });
          const terminal = yield* target.processes.listProcesses({ tag, state: "terminal" });
          const events = yield* target.processes
            .streamProcessLogs({ id })
            .pipe(Stream.runCollect, Effect.timeout("20 seconds"));
          yield* target.processes.cleanupProcess({ id });
          const gone = yield* target.processes.getProcess({ id }).pipe(
            Effect.as(false),
            Effect.catchTag("ProcessNotFound", () => Effect.succeed(true)),
          );
          return {
            state: byId.state,
            kind: byId.kind,
            name: byId.name ?? null,
            tag: byId.tag ?? null,
            aliasResolves: byName.id === id,
            listedRunning: running.items.some((p) => p.id === id),
            logs: {
              stdout: channel(logs.frames, "stdout"),
              stderr: channel(logs.frames, "stderr"),
            },
            exit: { reason: exit.reason ?? null, signal: exit.signal ?? null },
            listedTerminal: terminal.items.some((p) => p.id === id),
            streamed: {
              events: [...new Set(events.map((e) => e.event))],
              stdout: events
                .flatMap((e) =>
                  e.event === "log" && e.data.channel === "stdout" ? [e.data.data] : [],
                )
                .join(""),
              last: events.at(-1)?.event ?? null,
            },
            gone,
          };
        }).pipe(Effect.ensuring(cleanup(id)));

        // `killProcesses` stops every process with a tag at once.
        const groupTag = fxName(stage, "group");
        // Each process is cleaned up when the route's scope closes, so `a` is
        // cleaned even when creating `b` fails.
        const sleeper = Effect.acquireRelease(
          target.processes.createProcess({
            kind: "exec",
            shellCommand: "sleep 60",
            tag: groupTag,
          }),
          (p) => cleanup(p.id),
        );
        const a = yield* sleeper;
        const b = yield* sleeper;
        const killed = yield* target.processes.killProcesses({
          tag: groupTag,
          timeoutMs: 10_000,
        });
        const after = yield* target.processes.listProcesses({ tag: groupTag, state: "running" });
        const group = {
          killedBoth: [a.id, b.id].every((pid) => killed.processIds.includes(pid)),
          stillRunning: after.items.length,
        };

        return { ...observed, group };
      }),

      // Interpreter sessions keep state between code runs.
      "/sessions": Effect.gen(function* () {
        const session = yield* target.sessions.createSession({ kernel: "javascript" });
        const run = (code: string) =>
          Effect.gen(function* () {
            const proc = yield* target.processes.createProcess({
              kind: "code",
              sessionId: session.id,
              code,
            });
            const exit = yield* target.processes.waitProcess({ id: proc.id, timeoutMs: 30_000 });
            const logs = yield* target.processes.getProcessLogs({ id: proc.id });
            return {
              id: proc.id,
              exitCode: exit.exitCode ?? null,
              reason: exit.reason ?? null,
              stdout: channel(logs.frames, "stdout"),
              channels: [...new Set(logs.frames.map((f) => f.channel))],
            };
          });
        return yield* Effect.gen(function* () {
          const set = yield* run("globalThis.counter = 41;");
          const read = yield* run("console.log(String(globalThis.counter + 1));");
          const fetched = yield* target.sessions.getSession({ id: session.id });
          const listed = yield* target.sessions.listSessions({});
          yield* target.sessions.deleteSession({ id: session.id });
          const gone = yield* target.sessions.getSession({ id: session.id }).pipe(
            Effect.as(false),
            Effect.catchTag("SessionNotFound", () => Effect.succeed(true)),
          );
          return {
            kernel: session.kernel,
            active: fetched.active,
            set: { reason: set.reason, exitCode: set.exitCode },
            read: { reason: read.reason, stdout: read.stdout.trim(), channels: read.channels },
            members: [set.id, read.id].every((pid) => fetched.processIds.includes(pid)),
            listed: listed.items.some((s) => s.id === session.id),
            gone,
          };
        }).pipe(
          Effect.ensuring(target.sessions.deleteSession({ id: session.id }).pipe(Effect.ignore)),
        );
      }),

      // A server a started process runs: listed, ready, and reachable through its preview port.
      "/ports": Effect.gen(function* () {
        const server = yield* target.start([
          "node",
          "-e",
          `require("http").createServer((q, r) => r.end("pong:" + q.url)).listen(${ServerPort})`,
        ]);
        const served = yield* Effect.gen(function* () {
          yield* target.waitUntilReady({ port: ServerPort }, { timeout: "30 seconds" });
          const listed = yield* target.ports.listPorts({});
          const inUse = yield* target.ports.checkPortInUse({ port: String(ServerPort) });
          const commandReady = yield* target
            .waitUntilReady(
              {
                command: [
                  "node",
                  "-e",
                  `require("net").connect(${ServerPort}).on("connect", () => process.exit(0)).on("error", () => process.exit(1))`,
                ],
              },
              { timeout: "30 seconds" },
            )
            .pipe(Effect.as(true));
          const notReady = yield* target
            .waitUntilReady({ port: ServerPort + 1 }, { timeout: "3 seconds" })
            .pipe(
              Effect.as(false),
              Effect.catchTag("DaytonaV2.SandboxNotReady", () => Effect.succeed(true)),
            );
          const port = yield* target.getTcpPort(ServerPort);
          // A fresh preview URL can take a few seconds to route.
          const fetched = yield* port.fetch(HttpClientRequest.get("/hello?x=1")).pipe(
            Effect.flatMap((r) => Effect.map(r.text, (body) => ({ status: r.status, body }))),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (r) => r.status === 200,
              times: 15,
            }),
          );
          return {
            listed: listed.ports.includes(ServerPort),
            inUse: inUse.isInUse,
            commandReady,
            notReady,
            previewPort: port.port,
            previewUrl: typeof port.url === "string" && port.url.length > 0,
            fetched,
          };
        }).pipe(Effect.ensuring(ignoreKill(server)));
        // Killing the server frees its port.
        const released = yield* target.ports.listPorts({}).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (r) => !r.ports.includes(ServerPort),
            times: 20,
          }),
          Effect.map((r) => !r.ports.includes(ServerPort)),
        );
        return { ...served, released };
      }),
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const route = routes[new URL(request.url, "http://host").pathname];
        if (route === undefined) return HttpServerResponse.text("ok");
        return yield* route.pipe(
          Effect.scoped,
          Effect.flatMap((body) => HttpServerResponse.json(body)),
          Effect.catchCause((cause) =>
            Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
          ),
        );
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        DaytonaV2.ConnectSandboxHttp,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}

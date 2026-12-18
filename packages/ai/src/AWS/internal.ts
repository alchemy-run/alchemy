import type * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { SandboxHandle } from "../Sandbox.ts";
import { DirectoryWorkspaces } from "../Workspaces.ts";

/** The directory the service starts a session's tools in. */
const WORKING_DIRECTORY = "/mnt/workspace";

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

export type RunCommand = Effect.Success<ReturnType<AgentCore.InvokeAgentRuntimeCommand["Service"]>>;

/** What a script's `exec` and `start` take. */
interface RunOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** Milliseconds before the command is killed. */
  readonly timeout?: number;
}

/**
 * The command the runtime is given for `line`. The runtime does not parse
 * its command with a shell, so the script travels as one plain word.
 */
const commandOf = (
  line: string | ReadonlyArray<string>,
  options: RunOptions | undefined,
  before: ReadonlyArray<string> = [],
  home: string = WORKING_DIRECTORY,
) =>
  // The outer shell's own stderr is dropped, so killing the script does not
  // add the shell's "Terminated" to what the script printed.
  `sh -c "exec 3>&2 2>/dev/null; echo ${toBase64(
    [
      ...before,
      ...Object.entries(options?.env ?? {}).map(([key, value]) => `export ${key}=${quote(value)}`),
      // Where the service starts Claude's own tools, so a relative path
      // names the same file for both.
      `cd ${quote(options?.cwd ?? home)}`,
      typeof line === "string" ? line : line.map(quote).join(" "),
    ].join("\n"),
  )} | base64 -d | sh 2>&3"`;

const timeoutOf = (options: RunOptions | undefined) =>
  options?.timeout === undefined ? {} : { timeout: Math.max(1, Math.ceil(options.timeout / 1000)) };

let started = 0;

/**
 * The container of the session `id` on the runtime. A command is run by a
 * shell there, as the container's user. A started command's output is
 * followed over one request, so it lasts as long as the runtime lets one
 * command run.
 */
export const containerOf = (
  command: RunCommand,
  id: string,
  /** Where a command starts when it names no directory. */
  home: string = WORKING_DIRECTORY,
): SandboxHandle => ({
  exec: (line, options?: RunOptions) =>
    Effect.gen(function* () {
      const response = yield* command({
        runtimeSessionId: id,
        body: { command: commandOf(line, options, [], home), ...timeoutOf(options) },
      });
      let stdout = "";
      let stderr = "";
      let exitCode: number | undefined;
      yield* Stream.runForEach(response.stream, (part) =>
        Effect.sync(() => {
          stdout += part.chunk?.contentDelta?.stdout ?? "";
          stderr += part.chunk?.contentDelta?.stderr ?? "";
          exitCode = part.chunk?.contentStop?.exitCode ?? exitCode;
        }),
      );
      return { exitCode, stdout, stderr };
    }),
  start: (line, options?: RunOptions) =>
    Effect.gen(function* () {
      // The shell's own process id, kept where `kill` finds it.
      const now = yield* Clock.currentTimeMillis;
      const pid = `/tmp/alchemy-started-${now.toString(36)}-${started++}.pid`;
      const response = yield* command({
        runtimeSessionId: id,
        body: {
          command: commandOf(line, options, [`echo $$ >${pid}`], home),
          ...timeoutOf(options),
        },
      });
      const encoder = new TextEncoder();
      return {
        output: Stream.flatMap(response.stream, (part) =>
          Stream.fromIterable([
            ...(part.chunk?.contentDelta?.stdout
              ? [{ fd: "stdout" as const, data: encoder.encode(part.chunk.contentDelta.stdout) }]
              : []),
            ...(part.chunk?.contentDelta?.stderr
              ? [{ fd: "stderr" as const, data: encoder.encode(part.chunk.contentDelta.stderr) }]
              : []),
          ]),
        ),
        kill: () =>
          command({
            runtimeSessionId: id,
            // The shell and everything it started: its children share its group.
            body: {
              command: commandOf(`kill -- -$(cat ${pid}) 2>/dev/null || kill $(cat ${pid})`, {
                cwd: "/",
              }),
            },
          }).pipe(Effect.flatMap((killed) => Stream.runDrain(killed.stream))),
      };
    }),
});

/** Where the AWS workspaces Layers mount a file system by default. */
export const DEFAULT_WORKSPACES_PATH = "/mnt/workspaces";

/** `AI.Workspaces` in a directory per session under what `mount` mounted. */
export const mountedWorkspaces = <E, R>(mount: Effect.Effect<{ readonly path: string }, E, R>) =>
  Layer.unwrap(Effect.map(mount, ({ path }) => DirectoryWorkspaces(path)));

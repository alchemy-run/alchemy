/**
 * A session of an AgentCore Runtime as a sandbox: what `AIAWS.AgentCoreSandboxes`
 * and the AWS harnesses run their commands through.
 *
 * @module
 */
import type * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { shellQuote } from "alchemy/Util/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import type { SandboxHandle } from "../../Sandbox.ts";

/** What `AgentCore.InvokeAgentRuntimeCommand` gives for a runtime: it runs one command in a session. */
export type RuntimeCommand = Effect.Success<
  ReturnType<AgentCore.InvokeAgentRuntimeCommand["Service"]>
>;

/** The directory the runtime starts a session's commands in. */
const WORKING_DIRECTORY = "/mnt/workspace";

/** What a sandbox's `exec` and `start` take. */
interface RunOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** Milliseconds before the command is killed. */
  readonly timeout?: number;
}

/**
 * The command the runtime is given for `line`. The runtime runs its command
 * without a shell, so the script travels base64-encoded as one word, and a
 * shell in the session decodes and runs it.
 */
const commandOf = (
  line: string | ReadonlyArray<string>,
  options: RunOptions | undefined,
  before: ReadonlyArray<string> = [],
  home: string = WORKING_DIRECTORY,
) =>
  // The outer shell's own stderr is dropped, so killing the script does not
  // add the shell's "Terminated" to what the script printed.
  `sh -c "exec 3>&2 2>/dev/null; echo ${Base64.encode(
    [
      ...before,
      ...Object.entries(options?.env ?? {}).map(
        ([key, value]) => `export ${key}=${shellQuote(value)}`,
      ),
      // Where the service starts Claude's own tools, so a relative path
      // names the same file for both.
      `cd ${shellQuote(options?.cwd ?? home)}`,
      typeof line === "string" ? line : line.map(shellQuote).join(" "),
    ].join("\n"),
  )} | base64 -d | sh 2>&3"`;

/** The runtime takes a command's timeout in whole seconds. */
const timeoutOf = (options: RunOptions | undefined) =>
  options?.timeout === undefined ? {} : { timeout: Math.max(1, Math.ceil(options.timeout / 1000)) };

const encoder = new TextEncoder();

/**
 * A sandbox on the runtime session `id`: each command runs in the session's
 * microVM, as its user, over one `InvokeAgentRuntimeCommand` request, so a
 * started command lasts as long as the runtime lets one request run.
 */
export const runtimeSessionSandbox = (
  command: RuntimeCommand,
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
      // The API can't stop one command, only the whole session: the
      // command's shell writes its process id where `kill` finds it.
      const now = (yield* Clock.currentTimeMillis).toString(36);
      const salt = (yield* Random.nextIntBetween(0, 2 ** 31)).toString(36);
      const pid = `/tmp/alchemy-started-${now}-${salt}.pid`;
      const response = yield* command({
        runtimeSessionId: id,
        body: {
          command: commandOf(line, options, [`echo $$ >${pid}`], home),
          ...timeoutOf(options),
        },
      });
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
              command: commandOf(
                `kill -- -$(cat ${pid}) 2>/dev/null || kill $(cat ${pid}); rm -f ${pid}`,
                { cwd: "/" },
              ),
            },
          }).pipe(Effect.flatMap((killed) => Stream.runDrain(killed.stream))),
      };
    }),
});

/**
 * `AI.Sandboxes` on Amazon Bedrock AgentCore Runtime.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { shellQuote } from "alchemy/Util/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import { type SandboxHandle, Sandboxes as SandboxesService } from "../Sandbox.ts";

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

/**
 * The runtime session of a sandbox key. A session id is at least 33
 * characters, and a key may be one.
 */
const sessionOf = (key: string) => `alchemy-sandbox-${key}-`.padEnd(33, "0");

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * Whether the runtime keeps a session's working directory across its
   * containers, which it does when it mounts session storage there
   * (`filesystemConfigurations: [{ sessionStorage: { mountPath:
   * "/mnt/workspace" } }]`). `suspend` then stops the session and keeps its
   * files, and `remove` empties the directory first.
   *
   * @default false
   */
  readonly persistent?: boolean;
}

/**
 * Run a harness's sandboxes on an Amazon Bedrock AgentCore Runtime: each is
 * one session of the runtime, a microVM of its own started from the
 * runtime's image the first time it is used. The host is granted
 * `bedrock-agentcore:InvokeAgentRuntimeCommand` and `StopRuntimeSession` on
 * the runtime, and signs with its own role: there is no key.
 *
 * The image must keep a server on port 8080 that answers the runtime's
 * health check, as `AWS.Bedrock.ToolRunner`'s does. A command runs as the
 * container's user, with the permissions of the role the runtime runs as.
 *
 * A sandbox's files live in its container. One left idle is ended by the
 * runtime after its idle timeout, and the next `open` starts an empty one.
 * To keep them, mount session storage on the runtime's working directory
 * and say `persistent: true`: `suspend` then stops the session, which stops
 * paying for it, and its files are there when it is opened again. A started
 * command's output is followed over one request and takes no input, so it
 * suits a harness that only reads what its command prints.
 *
 * **Example:** Sandboxes on a runtime
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", { packages: ["git", "nodejs", "npm"] });
 *
 * export const Sandbox = AIAWS.Sandboxes(Base);
 * ```
 *
 * **Example:** Sandboxes that keep their files while suspended
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", {
 *   filesystemConfigurations: [{ sessionStorage: { mountPath: "/mnt/workspace" } }],
 * });
 *
 * export const Sandbox = AIAWS.Sandboxes(Base, { persistent: true });
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const Sandboxes = <E, R>(
  runtime: Effect.Effect<AgentCore.Runtime, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const resolved = yield* runtime;
      const command = yield* AgentCore.InvokeAgentRuntimeCommand(resolved);
      const stop = yield* AgentCore.StopRuntimeSession(resolved);
      const end = (key: string) =>
        stop({ runtimeSessionId: sessionOf(key) }).pipe(
          // A session that never started, or already ended, is gone.
          Effect.catchTag("ResourceNotFoundException", () => Effect.void),
        );
      return {
        open: (key) => Effect.succeed(runtimeSessionSandbox(command, sessionOf(key))),
        // Without storage, stopping a session would take its files with it.
        suspend: (key) => (options.persistent === true ? end(key) : Effect.void),
        remove: (key) =>
          options.persistent === true
            ? // The storage outlives the session: what is in it goes first.
              runtimeSessionSandbox(command, sessionOf(key))
                .exec("find . -mindepth 1 -delete")
                .pipe(Effect.andThen(end(key)))
            : end(key),
      };
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(AgentCore.InvokeAgentRuntimeCommandHttp, AgentCore.StopRuntimeSessionHttp),
    ),
  );

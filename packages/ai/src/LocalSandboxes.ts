/**
 * `AI.Sandboxes` on the machine the program runs on.
 *
 * @module
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { messageOf } from "./internal/HostTools.ts";
import { mountWorkspaces, WorkspaceUnsupported } from "./internal/workspaces.ts";
import { SandboxError, Sandboxes, type SandboxHandle } from "./Sandbox.ts";

interface RunOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** Milliseconds before the command is killed. */
  readonly timeout?: number;
}

const failed = (operation: string) => (cause: { readonly message: string }) =>
  new SandboxError({ operation, code: "unknown", message: cause.message });

/**
 * Give a harness the machine its program runs on as its sandboxes: a
 * command is a child process of the program, as the program's own user,
 * and a sandbox is a working directory of its own.
 *
 * Use it where the machine is the isolation: a program hosted on an
 * `AWS.BedrockAgentCore.Runtime`, whose every session runs in a microVM of
 * its own, or a container that serves one conversation. Nothing separates
 * a command from the program: it reads the program's environment and
 * files, and has its credentials. On a platform that marks its hosts as
 * sandboxes, a binding that would put a secret there fails the deploy
 * unless it runs in a gateway.
 *
 * Where a sandbox's directory is comes from the `AI.Workspaces` it is
 * given, which mounts on the program's own host. With
 * `AI.EphemeralWorkspaces` it is a directory beside the program.
 *
 * `suspend` does nothing, and `remove` deletes the sandbox's directory.
 * The program must run where processes can be started: a server or a
 * container, not a Cloudflare Worker.
 *
 * **Example:** Claude Code beside the program, in a directory of the machine
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
 * import * as Layer from "effect/Layer";
 *
 * export const Harness = ClaudeCode.Harness().pipe(
 *   Layer.provide(
 *     AI.LocalSandboxes().pipe(
 *       Layer.provide(AI.DirectoryWorkspaces("/tmp/sandboxes", { lasting: false })),
 *     ),
 *   ),
 * );
 * ```
 *
 * **Example:** Workspaces on a file system that outlives the machine
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * const Root = Effect.gen(function* () {
 *   const fileSystem = yield* AWS.EFS.FileSystem("Workspaces", {});
 *   return yield* AWS.EFS.AccessPoint("Root", {
 *     fileSystemId: fileSystem.fileSystemId,
 *     posixUser: { uid: 1000, gid: 1000 },
 *     rootDirectory: { path: "/workspaces", creationInfo: { ownerUid: 1000, ownerGid: 1000, permissions: "755" } },
 *   });
 * });
 *
 * export const Harness = ClaudeCode.Harness().pipe(
 *   Layer.provide(AI.LocalSandboxes().pipe(Layer.provide(AIAWS.EfsWorkspaces(Root)))),
 * );
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 */
export const LocalSandboxes = () =>
  Layer.effect(
    Sandboxes,
    Effect.gen(function* () {
      const spawner = Option.getOrUndefined(yield* Effect.serviceOption(ChildProcessSpawner));
      // The sandbox is this machine: the workspaces mount on the program's own host.
      const workspaces = yield* mountWorkspaces({ platform: "AI.LocalSandboxes" });
      // With no directory of its own, a sandbox works beside the program.
      const root = yield* Effect.sync(() => process.cwd());
      const directoryOf = Effect.fn(function* (key: string) {
        const workspace = yield* Effect.mapError(workspaces.open(key), (cause) =>
          failed("open")({ message: messageOf(cause) }),
        );
        if ((workspace.mounts?.length ?? 0) > 0) {
          return yield* Effect.die(
            new WorkspaceUnsupported({
              message:
                "AI.LocalSandboxes creates no sandbox to mount on: provide a workspaces Layer that mounts on the program's host.",
            }),
          );
        }
        return workspace.directory ?? `${root}/${key}`;
      });

      const spawn = (command: ChildProcess.Command) =>
        spawner === undefined
          ? Effect.fail(
              new SandboxError({
                operation: "exec",
                code: "unsupported",
                message: "AI.LocalSandboxes needs a host that can start processes.",
              }),
            )
          : Effect.mapError(spawner.spawn(command), failed("exec"));

      const commandOf = (
        line: string | ReadonlyArray<string>,
        directory: string,
        run: RunOptions | undefined,
      ) => {
        const made = {
          cwd: run?.cwd ?? directory,
          env: run?.env,
          extendEnv: true,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        } as const;
        return typeof line === "string"
          ? ChildProcess.make("/bin/sh", ["-c", line], made)
          : ChildProcess.make(line[0]!, line.slice(1), made);
      };

      /** The key's working directory, there before anything runs in it. */
      const made = Effect.fn(function* (key: string) {
        const directory = yield* directoryOf(key);
        const handle = yield* spawn(
          ChildProcess.make("mkdir", ["-p", directory], { stdin: "ignore" }),
        );
        yield* Effect.mapError(handle.exitCode, failed("open"));
        return directory;
      }, Effect.scoped);

      const handleOf = (directory: string): SandboxHandle => ({
        exec: (line, run?: RunOptions) => {
          const ran = Effect.gen(function* () {
            const handle = yield* spawn(commandOf(line, directory, run));
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [
                handle.stdout.pipe(Stream.decodeText, Stream.mkString),
                handle.stderr.pipe(Stream.decodeText, Stream.mkString),
                handle.exitCode,
              ],
              { concurrency: "unbounded" },
            ).pipe(Effect.mapError(failed("exec")));
            return { exitCode: Number(exitCode), stdout, stderr };
            // Closing the command's scope kills it.
          }).pipe(Effect.scoped);
          return run?.timeout === undefined
            ? ran
            : ran.pipe(
                Effect.timeoutOrElse({
                  duration: Duration.millis(run.timeout),
                  orElse: () =>
                    Effect.fail(
                      new SandboxError({
                        operation: "exec",
                        code: "timeout",
                        message: `The command ran longer than ${run.timeout}ms and was killed.`,
                      }),
                    ),
                }),
              );
        },
        start: (line, run?: RunOptions) =>
          Effect.map(spawn(commandOf(line, directory, run)), (handle) => ({
            output: Stream.merge(
              Stream.map(handle.stdout, (data) => ({ fd: "stdout" as const, data })),
              Stream.map(handle.stderr, (data) => ({ fd: "stderr" as const, data })),
            ),
            kill: () => handle.kill(),
          })),
      });

      return {
        open: (key) => Effect.map(made(key), handleOf),
        // The machine is the program's: there is nothing to stop.
        suspend: () => Effect.void,
        remove: Effect.fn(function* (key) {
          const handle = yield* spawn(
            ChildProcess.make("rm", ["-rf", yield* directoryOf(key)], { stdin: "ignore" }),
          );
          yield* Effect.mapError(handle.exitCode, failed("remove"));
        }, Effect.scoped),
      };
    }),
  );

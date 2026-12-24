import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as SandboxApi from "alchemy/Sandbox";
import type { SandboxGranted } from "alchemy/Sandbox";
import { base64ToBytes } from "alchemy/Util/base64";
import { messageOf } from "alchemy/Util/error";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

/** A file operation or command in a conversation's sandbox failed. */
export class SandboxError extends Data.TaggedError("SandboxError")<{
  readonly operation: string;
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}> {}

/** What a command printed, and its exit code. */
export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The sandbox cut the output off at its own limit. */
  readonly truncated?: boolean;
}

export interface ExecOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** Milliseconds before the command is killed. */
  readonly timeout?: number;
}

/**
 * The sandbox of the conversation a tool call belongs to: its files and
 * its shell. A harness provides it to every tool handler, already scoped
 * to the call's conversation, so a tool never names a sandbox or a
 * conversation. Which platform it runs on is the `AI.Sandboxes` Layer the
 * harness was given.
 *
 * A tool whose handler uses it requires `AI.Sandboxes` where it is
 * provided or listed, so a harness without one does not compile.
 *
 * **Example:** A tool that runs a command in the conversation's sandbox
 * ```typescript
 * export class RunTests extends AI.Tool<RunTests>()("run_tests", {
 *   description: "Run the test suite and report failures.",
 *   parameters: Schema.Struct({ filter: Schema.optional(Schema.String) }),
 *   success: Schema.Struct({ exitCode: Schema.Number, output: Schema.String }),
 *   replay: "safe",
 * }) {}
 *
 * export const RunTestsLive = RunTests.make(
 *   Effect.gen(function* () {
 *     return Effect.fn(function* ({ filter }) {
 *       const sandbox = yield* AI.Sandbox;
 *       const result = yield* sandbox
 *         .exec(["npm", "test", ...(filter ? ["--", filter] : [])])
 *         .pipe(Effect.orDie);
 *       return { exitCode: result.exitCode, output: result.stdout.slice(-8000) };
 *     });
 *   }),
 * );
 * ```
 */
export class Sandbox extends Context.Service<
  Sandbox,
  {
    /** Run a program (an argument vector) or a shell line to completion. */
    readonly exec: (
      command: string | ReadonlyArray<string>,
      options?: ExecOptions,
    ) => Effect.Effect<ExecResult, SandboxError>;
    readonly readFile: (path: string) => Effect.Effect<Uint8Array, SandboxError>;
    readonly readTextFile: (path: string) => Effect.Effect<string, SandboxError>;
    readonly writeFile: (
      path: string,
      content: string | Uint8Array,
    ) => Effect.Effect<void, SandboxError>;
  }
>()("AI.Sandbox") {}

/**
 * What a harness needs from a platform's sandbox: commands run to completion, and a
 * background command whose output can be followed. Every Alchemy sandbox
 * handle (E2B, Daytona, Modal, Boat, Archil) has both.
 */
export interface SandboxHandle {
  exec(
    command: SandboxApi.Command,
    options?: any,
  ): Effect.Effect<
    {
      readonly exitCode: number | undefined;
      readonly stdout?: string;
      readonly stderr?: string;
      /** Daytona prints both streams as one. */
      readonly result?: string;
      /** The platform cut the output off at its own limit. */
      readonly truncated?: boolean;
    },
    unknown,
    RuntimeContext
  >;
  start(
    command: SandboxApi.Command,
    options?: any,
  ): Effect.Effect<
    {
      readonly output: Stream.Stream<SandboxApi.ProcessOutput, unknown, RuntimeContext>;
      kill(): Effect.Effect<unknown, unknown, RuntimeContext>;
    },
    unknown,
    RuntimeContext | Scope.Scope
  >;
  /**
   * The platform's own way to read and write a file, when it has one that
   * moves bytes as they are. Without it, files travel through `exec` as
   * base64, 30 KB a command.
   */
  readonly files?: {
    read(path: string): Effect.Effect<Uint8Array, unknown, RuntimeContext>;
    write(path: string, data: string | Uint8Array): Effect.Effect<unknown, unknown, RuntimeContext>;
  };
}

/**
 * The sandboxes a harness gives its conversations. The harness chooses a
 * `key` for each sandbox it wants (Pi uses one per conversation) and the
 * Layer maps that key to a sandbox on its platform. Tools never call it:
 * they use `AI.Sandbox`, which the harness opens from here for the call's
 * conversation. A key is lowercase
 * letters, digits and `-`, at most 48 characters, so it is usable as a
 * name or a label on every platform.
 *
 * All three operations are idempotent. `open` returns the key's sandbox
 * running, whatever state it was in: it creates it, resumes it, or returns
 * it as it is. `suspend` stops paying for compute and keeps the files where
 * the platform can; where it cannot, it does nothing. `remove` deletes the
 * sandbox and does nothing when it is already gone.
 *
 * Whether files outlive an idle sandbox is the platform's: a sandbox its
 * platform deleted is created again, empty, by the next `open`.
 *
 * A harness whose tools need files or a shell requires this service, so
 * that harness does not compile until a Layer is provided. Changing
 * platform is providing a different Layer.
 *
 * **Example:** E2B: found by metadata, paused on suspend
 * ```typescript
 * const E2BSandbox = Layer.effect(
 *   AI.Sandboxes,
 *   Effect.gen(function* () {
 *     const base = yield* E2B.Template("Base", { image: "node:22-bookworm" });
 *     const sandboxes = yield* E2B.CreateSandbox(base);
 *     const find = (key: string) =>
 *       sandboxes.list({ metadata: { key }, state: ["running", "paused"] });
 *
 *     return {
 *       open: Effect.fn(function* (key) {
 *         const [existing] = yield* find(key);
 *         return existing
 *           ? yield* sandboxes.connect(existing.sandboxID)
 *           : yield* sandboxes.create({ metadata: { key }, timeout: 600, autoPause: true });
 *       }),
 *       suspend: Effect.fn(function* (key) {
 *         const [existing] = yield* find(key);
 *         if (existing?.state !== "running") return;
 *         const sandbox = yield* sandboxes.connect(existing.sandboxID);
 *         yield* sandbox.pause();
 *       }),
 *       remove: Effect.fn(function* (key) {
 *         const found = yield* find(key);
 *         yield* Effect.forEach(found, (sandbox) => sandboxes.kill(sandbox.sandboxID));
 *       }),
 *     };
 *   }),
 * ).pipe(Layer.provide(E2B.CreateSandboxHttp));
 * ```
 *
 * **Example:** Modal: found by name, nothing to suspend
 * ```typescript
 * const ModalSandbox = Layer.effect(
 *   AI.Sandboxes,
 *   Effect.gen(function* () {
 *     const app = yield* Modal.App("App", {});
 *     const base = yield* Modal.Image("Base", { app, image: "node:22-bookworm" });
 *     const sandboxes = yield* Modal.CreateSandbox(base);
 *
 *     return {
 *       open: Effect.fn(function* (key) {
 *         return (
 *           (yield* sandboxes.fromName(key)) ??
 *           (yield* sandboxes.create({ name: key, idleTimeout: "10 minutes" }))
 *         );
 *       }),
 *       // Modal has no pause: it ends the sandbox once it is idle.
 *       suspend: () => Effect.void,
 *       remove: Effect.fn(function* (key) {
 *         const sandbox = yield* sandboxes.fromName(key);
 *         if (sandbox !== undefined) yield* sandbox.terminate();
 *       }),
 *     };
 *   }),
 * ).pipe(Layer.provide(Modal.CreateSandboxHttp));
 * ```
 */
export class Sandboxes extends Context.Service<
  Sandboxes,
  {
    /** The key's sandbox, running: created, resumed, or returned as it is. */
    readonly open: (key: string) => Effect.Effect<SandboxHandle, unknown, RuntimeContext>;
    /** Stop the key's sandbox and keep its files, where the platform can. */
    readonly suspend: (key: string) => Effect.Effect<unknown, unknown, RuntimeContext>;
    /** Delete the key's sandbox, if there is one. */
    readonly remove: (key: string) => Effect.Effect<unknown, unknown, RuntimeContext>;
  }
>()("AI.Sandboxes") {}

/**
 * A file's text for a tool that writes the whole file back: every byte comes
 * back as it was, and a file that is not UTF-8 is refused.
 *
 * @internal
 */
export const editableText = (path: string, bytes: Uint8Array) =>
  Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => `${path} is not UTF-8 text`,
  });

/** Bytes per write command: its base64 stays far below the 128 KiB Linux allows one argument. */
const WRITE_BYTES = 30 * 1024;

/**
 * A platform's sandbox handle as the `AI.Sandbox` a tool call uses, built
 * from the one call every platform has: a command run to completion. Files
 * travel as base64, so they survive a platform that carries output as text.
 *
 * A harness that has its own way into the sandbox (Pi's daemon) provides
 * `AI.Sandbox` from that instead.
 *
 * @internal
 */
export const sandboxOf = (handle: SandboxHandle): Sandbox["Service"] => {
  const run = (
    operation: string,
    command: SandboxApi.Command,
    options?: ExecOptions,
    path?: string,
  ) =>
    handle
      .exec(command, {
        ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(options?.env !== undefined ? { env: options.env } : {}),
        ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              operation,
              code: "unknown",
              message: messageOf(cause),
              ...(path !== undefined ? { path } : {}),
            }),
        ),
        Effect.map((result) => ({
          exitCode: result.exitCode ?? 0,
          stdout: result.stdout ?? result.result ?? "",
          stderr: result.stderr ?? "",
          ...(result.truncated ? { truncated: true } : {}),
        })),
        // A harness runs this where the platform's runtime context is provided.
      ) as unknown as Effect.Effect<ExecResult, SandboxError>;
  const file = (operation: string, path: string, script: string, ...args: ReadonlyArray<string>) =>
    Effect.flatMap(run(operation, ["sh", "-c", script, path, ...args], undefined, path), (result) =>
      result.exitCode === 0 && !result.truncated
        ? Effect.succeed(result.stdout)
        : Effect.fail(
            new SandboxError({
              operation,
              code: "unknown",
              // Part of a file must not pass for the whole: an edit would write it back.
              message: result.truncated
                ? "the sandbox cut the file off at its output limit"
                : result.stderr.trim() || `exited ${result.exitCode}`,
              path,
            }),
          ),
    );
  /** A call to the handle's own files, failing as a tool expects. */
  const own = <A>(operation: string, path: string, effect: Effect.Effect<A, unknown, any>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            operation,
            code: "unknown",
            message: messageOf(cause),
            path,
          }),
      ),
      // A harness runs this where the platform's runtime context is provided.
    ) as unknown as Effect.Effect<A, SandboxError>;
  const files = handle.files;
  // A platform's own file calls can be shell commands, which take a leading hyphen as an option.
  const named = (path: string) => (path.startsWith("-") ? `./${path}` : path);
  const readFile = (operation: string, path: string) =>
    files !== undefined
      ? own(operation, path, files.read(named(path)))
      : // Not a pipeline, whose status is its last command's: a file that
        // cannot be read, or a directory, would be read as empty.
        Effect.map(file(operation, path, 'base64 <"$0"'), base64ToBytes);
  return {
    exec: (command, options) =>
      run("exec", typeof command === "string" ? command : (command as SandboxApi.Command), options),
    readFile: (path) => readFile("readFile", path),
    readTextFile: (path) =>
      Effect.map(readFile("readTextFile", path), (bytes) => new TextDecoder().decode(bytes)),
    writeFile: (path, content) =>
      files !== undefined
        ? Effect.asVoid(own("writeFile", path, files.write(named(path), content)))
        : Effect.gen(function* () {
            const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
            yield* file("writeFile", path, `mkdir -p -- "$(dirname -- "$0")" && : >"$0"`);
            for (let offset = 0; offset < bytes.length; offset += WRITE_BYTES) {
              yield* file(
                "writeFile",
                path,
                `printf %s "$1" | base64 -d >>"$0"`,
                Base64.encode(bytes.subarray(offset, offset + WRITE_BYTES)),
              );
            }
          }),
  };
};

/**
 * What a session's sandbox is given by one binding: the environment a
 * command runs with, from the one it has so far. Read for each command.
 */
export type SandboxGrantEnv = (
  env: Readonly<Record<string, string>>,
) => Effect.Effect<SandboxGranted, never, RuntimeContext>;

/**
 * The environment a command runs with: what it set itself, then what each
 * grant adds to that, in the order the process mentions them.
 *
 * @internal
 */
export const grantedEnv = (
  grants: ReadonlyArray<SandboxGrantEnv>,
  env: Readonly<Record<string, string>> | undefined,
): Effect.Effect<Readonly<Record<string, string>>, never, RuntimeContext> =>
  Effect.reduce(
    grants,
    (): Readonly<Record<string, string>> => env ?? {},
    (so, grant) => Effect.map(grant(so), (granted) => granted.env),
  );

/**
 * A session's sandbox whose every command runs with what the session's
 * process was granted: each grant is read for each command, so a credential
 * that expires is always a fresh one.
 *
 * @internal
 */
export const granting = (
  sandbox: Sandbox["Service"],
  grants: ReadonlyArray<SandboxGrantEnv>,
): Sandbox["Service"] =>
  grants.length === 0
    ? sandbox
    : {
        ...sandbox,
        exec: (command, options) =>
          Effect.flatMap(
            // A harness runs this where the platform's runtime context is provided.
            grantedEnv(grants, options?.env) as unknown as Effect.Effect<Record<string, string>>,
            (env) => sandbox.exec(command, { ...options, env }),
          ),
      };

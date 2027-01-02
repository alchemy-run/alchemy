import type { ConfigError } from "@distilled.cloud/core/errors";
import type { InvalidInput } from "@distilled.cloud/core/protocol-http";
import * as computerUse from "@distilled.cloud/daytona/v2/computer_use";
import type { Credentials } from "@distilled.cloud/daytona/v2/Credentials";
import * as docker from "@distilled.cloud/daytona/v2/docker";
import * as envSvc from "@distilled.cloud/daytona/v2/env";
import type { TokenRequestFailed } from "@distilled.cloud/daytona/v2/Errors";
import * as events from "@distilled.cloud/daytona/v2/Events";
import * as filesSvc from "@distilled.cloud/daytona/v2/files";
import * as git from "@distilled.cloud/daytona/v2/git";
import * as images from "@distilled.cloud/daytona/v2/images";
import * as info from "@distilled.cloud/daytona/v2/info";
import * as ports from "@distilled.cloud/daytona/v2/ports";
import * as previews from "@distilled.cloud/daytona/v2/previews";
import * as processes from "@distilled.cloud/daytona/v2/processes";
import type { DaytonaOpError } from "@distilled.cloud/daytona/v2/Protocol";
import * as Pty from "@distilled.cloud/daytona/v2/Pty";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as sessions from "@distilled.cloud/daytona/v2/sessions";
import * as snapshots from "@distilled.cloud/daytona/v2/snapshots";
import * as toolbox from "@distilled.cloud/daytona/v2/Toolbox";
import * as toolboxSystem from "@distilled.cloud/daytona/v2/toolbox_system";
import * as toolboxVolumes from "@distilled.cloud/daytona/v2/toolbox_volumes";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Sandbox from "alchemy/Sandbox";
import { reveal } from "alchemy/Util/Redaction";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import {
  collectProcessLogs,
  ProcessTerminated,
  ProcessTimedOut,
  resolveExitCode,
  waitProcessChunked,
} from "./internal/Process.ts";
import { pick, type SandboxFixed, scopeModule, type ScopedModule } from "./internal/Scoped.ts";
import { inSandbox } from "./internal/Toolbox.ts";
import { toMillis } from "./internal/Wait.ts";

export { ProcessTerminated, ProcessTimedOut };

/** Operations of the sandboxes service that act on one sandbox (excluding project-secret reads/writes). */
const SANDBOX_OPERATIONS = [
  "getSandbox",
  "deleteSandbox",
  "startSandbox",
  "stopSandbox",
  "pauseSandbox",
  "resumeSandbox",
  "restartSandbox",
  "forkSandbox",
  "setSandboxLabels",
  "getSandboxNetworkPolicy",
  "setSandboxNetworkPolicy",
  "updateSandboxLifecyclePolicy",
  "resetSandboxIdleTimer",
  "mintSandboxAccessToken",
  "rotateSandboxSigningKey",
  "signSandboxFileUrl",
  "getSandboxLogs",
  "getSandboxConsoleLogs",
  "getSandboxBuildLogsUrl",
  "createSandboxProcessExitAction",
  "getSandboxProcessExitAction",
  "deleteSandboxProcessExitAction",
] as const;

type SandboxOperations = Pick<typeof sandboxes, (typeof SANDBOX_OPERATIONS)[number]>;

/**
 * Every error the handle's cross-provider `alchemy/Sandbox` methods (`exec`,
 * `start`, `files`, `pty`, `getTcpPort`) can fail with: the toolbox's typed
 * process, file and preview errors (`FileNotFound`, `ProcessNotFound`, …),
 * {@link ProcessTimedOut} and {@link ProcessTerminated}, a failed sandbox-token
 * mint (`TokenRequestFailed`), missing credentials (`ConfigError`), rejected
 * input (`InvalidInput`), a WebSocket or SSE failure, and transport errors.
 * The scoped modules (`processes`, `fs`, `git`, …) fail with their own
 * operation's error union instead.
 */
export type DaytonaError =
  | DaytonaOpError
  | ConfigError
  | TokenRequestFailed
  | InvalidInput
  | ProcessTimedOut
  | ProcessTerminated
  | processes.CreateProcessError
  | processes.GetProcessError
  | processes.GetProcessLogsError
  | processes.WaitProcessError
  | processes.WriteProcessStdinError
  | processes.SignalProcessError
  | processes.ResizeProcessError
  | filesSvc.DownloadFileError
  | filesSvc.UploadFileError
  | filesSvc.ListFilesError
  | filesSvc.GetFileInfoError
  | filesSvc.DeleteFileError
  | filesSvc.CreateFolderError
  | previews.CreateSandboxPreviewUrlError
  | Pty.ToolboxSocketError
  | toolbox.ToolboxStreamError
  | HttpClientError.HttpClientError;

/**
 * What `exec` returns once the command exits. A non-zero exit is a result,
 * not a failure.
 */
export interface ExecResult {
  /** The command's exit code. */
  readonly exitCode: number;
  /** Everything the command wrote to stdout. */
  readonly stdout: string;
  /** Everything the command wrote to stderr. */
  readonly stderr: string;
  /** stdout and stderr interleaved in the order the daemon logged them. */
  readonly result: string;
}

/**
 * Options for `exec` and `start`: `cwd` (default: the sandbox's working
 * directory), extra `env` for this command only, and `timeout`, after which
 * the process is killed with `SIGKILL` and the call fails with
 * {@link ProcessTimedOut} (default: no limit). `start` writes stdin through
 * {@link SandboxProcess}'s `write` instead of an option.
 */
export type ExecOptions = Omit<Sandbox.ExecOptions, "stdin">;

/**
 * A command: a shell string (`"npm test && echo ok"`, run by the sandbox's
 * shell) or an argument vector (`["node", "-e", script]`), run directly with
 * nothing split, quoted or expanded.
 */
export type Command = Sandbox.Command;

/**
 * A process `start` launched (`POST /processes`, stdin open, logs kept until
 * cleanup). `output` streams its stdout and stderr chunks over SSE
 * (`GET /processes/{id}/logs?follow=true`) and ends when it exits; `write`
 * sends to its stdin (`POST /processes/{id}/stdin`, text or base64 for bytes);
 * `kill(signal)` signals it (`POST /processes/{id}/signals`, default
 * `SIGKILL`); `wait` resolves to `{ exitCode }` on a normal exit and fails
 * with {@link ProcessTerminated} (reason `"signaled"`) when it was killed, or
 * {@link ProcessTimedOut} past the `timeout` option.
 */
export interface SandboxProcess extends Sandbox.Process<DaytonaError> {
  /** Daytona process ID, the same as `id`. Use it with `processes.*` and `pty.attach`. */
  readonly processId: string;
}

/**
 * Files in the sandbox, over the toolbox's files API. `read` / `readText`
 * download a file (`GET /files/download`), `write` uploads a string or bytes
 * (`POST /files/upload`), `list` lists a
 * directory (`GET /files`), and `stat` returns a {@link filesSvc.FileInfo}
 * (`GET /files/info`). A missing path fails with `FileNotFound`. For bulk
 * transfers, search, moves and permissions, use the handle's `fs` module.
 */
export interface SandboxFiles extends Sandbox.Files<DaytonaError, filesSvc.FileInfo> {
  /** Delete a file or a directory and everything in it (`DELETE /files?recursive=true`). */
  remove(path: string): Effect.Effect<void, DaytonaError, RuntimeContext>;
  /**
   * Create a directory and its missing parents (`POST /files/folder`).
   */
  makeDir(
    path: string,
    options?: {
      /**
       * Octal permissions for the new directory.
       * @default "755"
       */
      readonly mode?: string;
    },
  ): Effect.Effect<void, DaytonaError, RuntimeContext>;
  /**
   * Watch a directory as server-sent events (`GET /files/watch`): a `start`
   * event once the watch is armed, then an `fs` event per change (its `data`
   * carries `name`, `type` and `isDir`). Write only after `start`, or the
   * change can be missed. The stream runs until interrupted.
   */
  watch(
    path: string,
    options?: {
      /**
       * Watch nested subdirectories too.
       * @default false
       */
      readonly recursive?: boolean;
    },
  ): Stream.Stream<
    toolbox.WatchFilesEvent,
    toolbox.ToolboxStreamError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext
  >;
}

/** Options for `pty.open`. */
export interface PtyOpenOptions {
  /**
   * Command to run in the terminal.
   * @default the sandbox user's login shell
   */
  readonly command?: Command;
  /**
   * Terminal width in columns.
   * @default 80
   */
  readonly cols?: number;
  /**
   * Terminal height in rows.
   * @default 24
   */
  readonly rows?: number;
  /**
   * Working directory.
   * @default the sandbox's working directory
   */
  readonly cwd?: string;
  /** Extra environment variables for the terminal's process. */
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * A terminal attached over a WebSocket (`GET /processes/{id}/attach`), raw
 * bytes both ways: `output` streams what the terminal prints (consume it
 * once), `write` types into it (keystrokes, commands ending in `\n`, control
 * bytes), and `resize` changes its size (`POST /processes/{id}/resize`). The
 * attachment closes with the scope it was opened in; the process keeps running
 * until it exits or is killed.
 */
export interface PtyConnection extends Sandbox.PtyConnection<DaytonaError> {
  /** Kill the terminal's process with `SIGKILL` (`POST /processes/{id}/signals`). */
  readonly kill: Effect.Effect<void, DaytonaError, RuntimeContext>;
  /**
   * Wait for the terminal's process to end (`GET /processes/{id}/wait`, in
   * chunks of at most 60 s). Unlike `SandboxProcess.wait` it doesn't fail on a
   * kill: the {@link processes.ExitResult} carries `reason` (`"exited"`,
   * `"signaled"`, …), `exitCode` and `signal`.
   */
  readonly wait: Effect.Effect<processes.ExitResult, DaytonaError, RuntimeContext>;
}

/** Interactive terminals in the sandbox: open a new one, or attach to a running one. */
export interface SandboxPty extends Sandbox.Pty<DaytonaError, PtyOpenOptions | undefined> {
  /**
   * Start a process in a new terminal (`POST /processes` with `kind: "pty"`)
   * and attach to it. Kill it (`conn.kill`) when done: closing the scope only
   * detaches.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * const output = yield* Effect.scoped(
   *   Effect.gen(function* () {
   *     const conn = yield* devBox.pty.open({ cols: 120, rows: 40 });
   *     const decoder = new TextDecoder();
   *     yield* conn.write("ls -la && exit\n");
   *     const chunks = yield* Stream.runCollect(conn.output);
   *     return chunks.map((bytes) => decoder.decode(bytes)).join("");
   *   }),
   * );
   * ```
   */
  open(
    options?: PtyOpenOptions,
  ): Effect.Effect<PtyConnection, DaytonaError, RuntimeContext | Scope.Scope>;
  /**
   * Attach to a running terminal process by ID (`GET /processes/{id}/attach`),
   * for example one another request opened.
   */
  attach(
    processId: string,
    options?: {
      /** Replay the output logged after this log cursor before the live output. */
      readonly cursor?: string;
    },
  ): Effect.Effect<PtyConnection, DaytonaError, RuntimeContext | Scope.Scope>;
}

/** An open sandbox events socket. */
export interface SandboxEventsConnection {
  /** The region whose socket this is. */
  readonly region: string;
  /** State frames as they arrive. Consume it once. */
  readonly events: Stream.Stream<events.ServerFrame, events.SandboxEventsError>;
  /** Follow more sandboxes. */
  readonly subscribe: (
    ids: ReadonlyArray<string | events.SubscribeRequestIdsItem>,
  ) => Effect.Effect<void, events.SandboxEventsError>;
  /** Stop following sandboxes. */
  readonly unsubscribe: (
    ids: ReadonlyArray<string>,
  ) => Effect.Effect<void, events.SandboxEventsError>;
  readonly ping: Effect.Effect<void, events.SandboxEventsError>;
  /** Close the socket before its scope does. */
  readonly close: Effect.Effect<void, events.SandboxEventsError>;
}

/** Streaming and WebSocket process methods exposed under `sandbox.processes`. */
export interface SandboxProcessStreams {
  /**
   * Follow a process's logs as server-sent events
   * (`GET /processes/{id}/logs?follow=true`): `log` frames (`data.channel`,
   * `data.data`), state changes, and a final `eof` once the process has ended
   * and its logs are drained, which ends the stream. Resume with `cursor` or
   * `lastEventId`.
   */
  streamProcessLogs(
    request: toolbox.StreamProcessLogsRequest,
  ): Stream.Stream<
    toolbox.ProcessLogEvent,
    toolbox.ToolboxStreamError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext
  >;
  /**
   * Attach to a process's stdin and output over a WebSocket
   * (`GET /processes/{id}/attach`), raw bytes both ways. `pty.open` and
   * `pty.attach` wrap this.
   */
  attachPty(
    request: Pty.ConnectPtyRequest,
  ): Effect.Effect<
    Pty.PtyConnection["Service"],
    Pty.ToolboxSocketError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext | Scope.Scope
  >;
}

/** Bulk transfer and directory watch methods exposed under `sandbox.fs`. */
export interface SandboxBulkFiles {
  /** Watch a directory as server-sent events (`GET /files/watch`); `files.watch` wraps this. */
  watchFiles(
    request: toolbox.WatchFilesRequest,
  ): Stream.Stream<
    toolbox.WatchFilesEvent,
    toolbox.ToolboxStreamError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext
  >;
  /**
   * Write several files in one multipart request (`POST /files/bulk-upload`),
   * creating parent directories. The response lists the files written and a
   * per-file `errors` list; with `atomic`, each destination is replaced
   * atomically.
   */
  uploadFiles(
    request: toolbox.UploadFilesRequest,
  ): Effect.Effect<toolbox.BulkUploadResponse, toolbox.BulkTransferError, RuntimeContext>;
  /**
   * Read several files in one request (`POST /files/bulk-download`). Each
   * result carries the file's `data`, or an error `code` for a path that
   * couldn't be read (`FILE_NOT_FOUND` for a missing one), which fails only
   * its own entry.
   */
  downloadFiles(request: {
    /** Absolute paths to read. */
    readonly paths: ReadonlyArray<string>;
  }): Effect.Effect<
    ReadonlyArray<toolbox.DownloadFileResult>,
    toolbox.BulkTransferError,
    RuntimeContext
  >;
}

/**
 * A sandbox port reached through Daytona's preview proxy, from `getTcpPort`.
 * `fetch` sends a request to it: the request's path and query are appended to
 * `url`, and the preview `token` goes in `x-daytona-preview-token`.
 */
export interface SandboxPreviewPort extends Sandbox.SandboxPort<DaytonaError> {
  /** The port inside the sandbox. */
  readonly port: number;
  /** The port's preview URL. */
  readonly url: string;
  /**
   * The preview token for a private port. Send it as `x-daytona-preview-token`
   * to call `url` without `fetch`.
   */
  readonly token: Redacted.Redacted<string>;
}

/**
 * Runtime handle for one Daytona sandbox, from `CreateSandbox` (or, as
 * {@link ConnectedSandbox}, from `ConnectSandbox`). Every method needs the
 * host's `RuntimeContext`, so it runs only inside a deployed Worker, Lambda
 * or sandbox program.
 *
 * - **Cross-provider methods** (`alchemy/Sandbox`): `exec`, `start`, `files`,
 *   `pty` and `getTcpPort`, plus `waitUntilReady`. They fail with
 *   {@link DaytonaError}.
 * - **Sandbox operations** on the control plane, with `sandbox_id` filled in:
 *   `getSandbox`, `deleteSandbox`, `startSandbox`, `stopSandbox`,
 *   `pauseSandbox`, `resumeSandbox`, `restartSandbox`, `forkSandbox`,
 *   `setSandboxLabels`, `getSandboxNetworkPolicy` / `setSandboxNetworkPolicy`
 *   (optimistic, with `ifMatch` from the policy's `eTag`),
 *   `updateSandboxLifecyclePolicy`, `resetSandboxIdleTimer`,
 *   `mintSandboxAccessToken`, `rotateSandboxSigningKey` (invalidates every
 *   signed file URL: they answer 401 after), `signSandboxFileUrl`,
 *   `getSandboxLogs`, `getSandboxConsoleLogs`, `getSandboxBuildLogsUrl`, and
 *   `createSandboxProcessExitAction` / `getSandboxProcessExitAction` /
 *   `deleteSandboxProcessExitAction` (stop, pause or delete the sandbox when
 *   a process in it exits). Linux stop, start, pause, resume and fork need a
 *   `persistent` sandbox.
 * - **Toolbox modules**, the full Daytona toolbox API scoped to this
 *   sandbox: `processes`, `sessions`, `fs`, `git`, `computerUse`, `ports`,
 *   `info`, `docker`, `env`, `system` and `volumes`. Each takes the
 *   generated operation's request and fails with its typed errors.
 *
 * Toolbox calls go to the sandbox's toolbox proxy with a sandbox access token
 * minted from the binding's key on first use and cached per sandbox.
 */
export interface DaytonaSandbox
  extends
    ScopedModule<SandboxOperations>,
    Sandbox.SandboxExec<DaytonaError, ExecResult, ExecOptions>,
    Sandbox.SandboxProcesses<DaytonaError, ExecOptions>,
    Sandbox.SandboxFiles<DaytonaError, filesSvc.FileInfo>,
    Sandbox.SandboxPty<DaytonaError, PtyOpenOptions | undefined>,
    Sandbox.SandboxPorts<DaytonaError, SandboxPreviewPort> {
  /** The sandbox ID. */
  readonly sandboxId: string;
  /** The sandbox name. Names aren't unique in Daytona; the ID is. */
  readonly name: string;
  /** The region the sandbox runs in. */
  readonly regionId: string;
  /** The base URL of the sandbox's toolbox API, when Daytona reported one. */
  readonly toolboxProxyUrl: string | undefined;
  /**
   * Capture the sandbox's memory and disk as a snapshot named `name`
   * (`POST /sandboxes/{id}/snapshots`), Linux only. Returns once Daytona
   * accepts it, with the snapshot's ID and status; the snapshot becomes usable
   * later. Prefer `CreateSnapshot`'s `capture`, which waits.
   */
  readonly createSnapshot: (input: {
    /** The project-unique snapshot name. */
    readonly name: string;
  }) => Effect.Effect<
    snapshots.AsyncOperation,
    snapshots.CreateSandboxSnapshotError,
    RuntimeContext
  >;
  /**
   * Capture the sandbox's disk as an image (`POST /sandboxes/{id}/images`).
   * Returns once Daytona accepts it, with the image's ID and status. Prefer
   * `CreateImage`'s `capture`, which waits.
   */
  readonly createImage: (input?: {
    /**
     * The project-unique image name. A named image is kept until deleted.
     * @default an anonymous image
     */
    readonly name?: string | null;
    /**
     * For an anonymous image only: delete it after this many seconds without
     * a sandbox being created from it.
     * @default the maximum, 7 days unless the organization changed it
     */
    readonly idle_expiry_seconds?: number | null;
  }) => Effect.Effect<images.AsyncOperation, images.CreateSandboxImageError, RuntimeContext>;
  /**
   * Open a WebSocket of this sandbox's state changes (mint a ticket with
   * `POST /events/{region}/ticket`, then `GET /events/{region}`), subscribed to
   * this sandbox. `events` emits a `snapshot` frame with the current status,
   * then an `event` frame per change (intermediate states may be skipped), and
   * `error` frames; consume it once. The socket closes with the scope.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime: stop the sandbox and wait for the event that says it stopped
   * yield* Effect.scoped(
   *   Effect.gen(function* () {
   *     const conn = yield* devBox.watchEvents();
   *     yield* devBox.stopSandbox();
   *     yield* conn.events.pipe(
   *       Stream.takeUntil((frame) => frame.type === "event" && frame.status === "stopped"),
   *       Stream.runDrain,
   *       Effect.timeout("2 minutes"),
   *     );
   *   }),
   * );
   * ```
   */
  watchEvents(): Effect.Effect<
    SandboxEventsConnection,
    events.ConnectSandboxEventsError,
    RuntimeContext | Scope.Scope
  >;
  /**
   * Preview ports (`/sandboxes/{id}/ports/...`): expose a port
   * (`setSandboxPort`, with `public: true` to drop the token), read and list
   * them, mint a preview URL and token (`createSandboxPreviewUrl`), signed
   * links that need no header (`createSandboxSignedPreviewUrl`;
   * `revokeSandboxSignedPreviewUrls` makes every link answer 404), and remove
   * one (`deleteSandboxPort`).
   */
  readonly previews: ScopedModule<typeof previews>;
  /**
   * Processes by ID or alias (`/processes`): create (`kind: "exec"`, `"pty"`
   * or `"code"` in an interpreter session), get, list by `tag` and `state`,
   * read log pages, wait, signal, write stdin, resize, kill every process with
   * a tag (`killProcesses`) and delete a finished process's record
   * (`cleanupProcess`), plus SSE log streaming and WebSocket attach. `exec`,
   * `start` and `pty` are built on these.
   */
  readonly processes: ScopedModule<typeof processes> & SandboxProcessStreams;
  /**
   * Interpreter sessions (`/sessions`): a long-lived kernel
   * (`createSession({ kernel })`) that keeps its state across the code
   * processes you run in it with `processes.createProcess({ kind: "code",
   * sessionId, code })`. Delete a session when done.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * const session = yield* devBox.sessions.createSession({ kernel: "javascript" });
   * const run = (code: string) =>
   *   Effect.gen(function* () {
   *     const proc = yield* devBox.processes.createProcess({
   *       kind: "code",
   *       sessionId: session.id,
   *       code,
   *     });
   *     yield* devBox.processes.waitProcess({ id: proc.id, timeoutMs: 30_000 });
   *     const logs = yield* devBox.processes.getProcessLogs({ id: proc.id });
   *     return logs.frames.map((f) => f.data).join("");
   *   });
   * yield* run("globalThis.counter = 41;");
   * const out = yield* run("console.log(globalThis.counter + 1);"); // logs 42
   * yield* devBox.sessions.deleteSession({ id: session.id });
   * ```
   */
  readonly sessions: ScopedModule<typeof sessions>;
  /**
   * The toolbox files API (`/files`): list a tree with `depth`, file info,
   * upload and download, move, search by name (`searchFiles`), search
   * contents (`findInFiles`), replace in files, set permissions, create
   * folders and delete; plus directory watching and multipart bulk transfer.
   * `files` is the short form of the common calls.
   */
  readonly fs: ScopedModule<typeof filesSvc> & SandboxBulkFiles;
  /**
   * Git in the sandbox (`/git`): clone (`branch`, `commit_id`, shallow
   * `depth`), init, status, branches (list, create, delete, checkout), add,
   * commit, reset, restore, history, remotes, config, pull and push. A path that isn't a repository fails with
   * `GitRepoNotFound`.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * const path = "/home/daytona/repo";
   * yield* devBox.git.cloneGit({ url: "https://github.com/octocat/Hello-World", path, depth: 1 });
   * yield* devBox.files.write(`${path}/notes.md`, "hello\n");
   * yield* devBox.git.addGit({ path, files: ["notes.md"] });
   * const commit = yield* devBox.git.commitGit({
   *   path,
   *   message: "add notes",
   *   author: "Alchemy",
   *   email: "bot@example.com",
   * });
   * const status = yield* devBox.git.getGitStatus({ path });
   * ```
   */
  readonly git: ScopedModule<typeof git>;
  /**
   * A Linux desktop to drive (`/computeruse`): start, stop and status,
   * display and window info, screenshots (full, region, compressed), mouse
   * moves, clicks, drags and scrolls, keyboard typing, keys and hotkeys, and
   * screen recordings. `startComputerUse` starts an XFCE desktop at 1280x720
   * on demand on a plain sandbox, ready within a few seconds; until then calls
   * fail with `DesktopNotReady`.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * const cu = devBox.computerUse;
   * // A desktop that is already starting answers DesktopNotReady: keep waiting for it.
   * yield* cu.startComputerUse().pipe(Effect.catchTag("DesktopNotReady", () => Effect.void));
   * yield* cu.getComputerUseStatus().pipe(
   *   Effect.repeat({
   *     schedule: Schedule.spaced("1 second"),
   *     until: (s) => s.desktop === "ready" || s.desktop === "failed",
   *     times: 30,
   *   }),
   * );
   * yield* cu.mouseClick({ x: 400, y: 300 });
   * yield* cu.keyboardType({ text: "hello" });
   * const { screenshot } = yield* cu.screenshot(); // base64 PNG
   * yield* cu.stopComputerUse();
   * ```
   */
  readonly computerUse: ScopedModule<typeof computerUse>;
  /** Listening TCP ports in the sandbox (`GET /port`), and whether one is in use. */
  readonly ports: ScopedModule<typeof ports>;
  /** The sandbox's working directory and the toolbox daemon's version. */
  readonly info: ScopedModule<typeof info>;
  /** The state of the sandbox's Docker daemon, when the image has one. */
  readonly docker: ScopedModule<typeof docker>;
  /**
   * Set and unset environment variables for processes started after the call
   * (`setEnv({ env })`, `setEnv({ unset })`).
   */
  readonly env: ScopedModule<typeof envSvc>;
  /** CPU, memory and disk usage of the sandbox. */
  readonly system: ScopedModule<typeof toolboxSystem>;
  /** Refresh a mounted volume's contents in the sandbox (`pullVolume`). */
  readonly volumes: ScopedModule<typeof toolboxVolumes>;
  /**
   * Run a command to completion (`POST /processes`, then
   * `GET /processes/{id}/wait` in chunks of at most 60 s, then the logs) and
   * return its exit code and output. A non-zero exit code is returned, not
   * failed. Past `timeout` the process is killed and `exec` fails with
   * {@link ProcessTimedOut}; a process that is killed or lost fails with
   * {@link ProcessTerminated}.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * const test = yield* devBox.exec("npm test", { cwd: "/home/daytona/repo", timeout: "5 minutes" });
   * if (test.exitCode !== 0) yield* Effect.logWarning(test.stderr);
   * // argv runs without a shell: nothing is split or expanded
   * const node = yield* devBox.exec(["node", "-e", "console.log(process.version)"]);
   * const slow = yield* devBox.exec("sleep 60", { timeout: "2 seconds" }).pipe(
   *   Effect.catchTag("Daytona.ProcessTimedOut", () => Effect.succeed(undefined)),
   * );
   * ```
   */
  exec(
    command: Command,
    options?: ExecOptions,
  ): Effect.Effect<ExecResult, DaytonaError, RuntimeContext>;
  /**
   * Start a long-running process (`POST /processes`) and return at once with a
   * {@link SandboxProcess} to stream its output, write its stdin, `wait` for
   * it, or `kill` it. The process keeps running when the scope closes; kill it
   * yourself.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * yield* Effect.scoped(
   *   Effect.gen(function* () {
   *     const build = yield* Effect.acquireRelease(
   *       devBox.start("npm run build", { cwd: "/home/daytona/repo" }),
   *       (proc) => proc.kill().pipe(Effect.ignore),
   *     );
   *     const decoder = new TextDecoder();
   *     yield* build.output.pipe(
   *       Stream.runForEach((chunk) => Effect.log(`${chunk.fd}: ${decoder.decode(chunk.data)}`)),
   *     );
   *     const { exitCode } = yield* build.wait;
   *   }),
   * );
   * ```
   */
  start(
    command: Command,
    options?: ExecOptions,
  ): Effect.Effect<SandboxProcess, DaytonaError, RuntimeContext | Scope.Scope>;
  /**
   * Read, write, list, stat, create and remove files, and watch directories.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * yield* devBox.files.makeDir("/home/daytona/work");
   * yield* devBox.files.write("/home/daytona/work/input.json", JSON.stringify({ n: 1 }));
   * const text = yield* devBox.files.readText("/home/daytona/work/input.json");
   * const entries = yield* devBox.files.list("/home/daytona/work");
   * const missing = yield* devBox.files.readText("/nope").pipe(
   *   Effect.catchTag("FileNotFound", () => Effect.succeed(undefined)),
   * );
   * ```
   */
  readonly files: SandboxFiles;
  /** Interactive terminals: `pty.open` a new one, or `pty.attach` to a running one. */
  readonly pty: SandboxPty;
  /**
   * Reach a TCP port in the sandbox through Daytona's preview proxy
   * (`POST /sandboxes/{id}/ports/{port}/preview-url`, which exposes the port
   * as private first if needed). Something must listen on the port for
   * requests to succeed: wait for it with `waitUntilReady({ port })`. A fresh
   * preview URL can take a few seconds to route.
   *
   * @example
   * ```typescript
   * import * as HttpClientRequest from "effect/http/HttpClientRequest";
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * yield* devBox.start("npm run dev -- --port 3000", { cwd: "/home/daytona/repo" });
   * yield* devBox.waitUntilReady({ port: 3000 }, { timeout: "1 minute" });
   * const port = yield* devBox.getTcpPort(3000);
   * const res = yield* port.fetch(HttpClientRequest.get("/health"));
   * ```
   */
  getTcpPort(port: number): Effect.Effect<SandboxPreviewPort, DaytonaError, RuntimeContext>;
  /**
   * Wait until the sandbox can serve: a TCP `port` (3000-9999) is listening,
   * or a `command` exits `0`. `running` only means the machine booted; a server
   * the image's entrypoint or your program starts comes up after that. The
   * check runs every `interval` (a port through `GET /port`, a command
   * through `exec`); a toolbox that doesn't answer yet counts as not ready.
   * Fails with {@link SandboxNotReady} when it hasn't passed by `timeout`.
   *
   * @example
   * ```typescript
   * import { DevBox } from "./sandboxes.ts";
   *
   * // init
   * const devBox = yield* Daytona.ConnectSandbox(DevBox);
   * // runtime
   * yield* devBox.waitUntilReady({ port: 8080 }, { timeout: "30 seconds" });
   * yield* devBox.waitUntilReady({ command: "pg_isready -h localhost" });
   * ```
   */
  waitUntilReady(
    check:
      | {
          /** A port in 3000-9999 that must be listening. */
          readonly port: number;
        }
      | {
          /** A command that must exit `0`. */
          readonly command: Command;
          /** The command's working directory. */
          readonly cwd?: string;
        },
    options?: {
      /**
       * How long to keep checking.
       * @default "2 minutes"
       */
      readonly timeout?: Duration.Input;
      /**
       * The pause between checks.
       * @default "1 second"
       */
      readonly interval?: Duration.Input;
    },
  ): Effect.Effect<void, SandboxNotReady, RuntimeContext>;
}

/**
 * `waitUntilReady`'s check never passed within its timeout. Catch it with
 * `Effect.catchTag("Daytona.SandboxNotReady", …)`.
 */
export class SandboxNotReady extends Data.TaggedError("Daytona.SandboxNotReady")<{
  /** The check that didn't pass, such as `port 3000` or `command pg_isready`. */
  readonly check: string;
  /** The timeout it was given, formatted. */
  readonly timeout: string;
}> {
  override get message() {
    return `Daytona sandbox not ready: ${this.check} did not pass within ${this.timeout}`;
  }
}

/**
 * Runtime handle for a `Daytona.Sandbox` declared in the stack, from
 * `ConnectSandbox`: every {@link DaytonaSandbox} method except
 * `deleteSandbox` (the stack owns the sandbox), `createSnapshot` and
 * `createImage` (capture with `CreateSnapshot` / `CreateImage`). Its identity
 * is bound at deploy and read at runtime, so `sandboxId`, `name`, `regionId`
 * and `toolboxProxyUrl` are Effects.
 */
export interface ConnectedSandbox extends Omit<
  DaytonaSandbox,
  | "sandboxId"
  | "name"
  | "regionId"
  | "toolboxProxyUrl"
  | "deleteSandbox"
  | "createSnapshot"
  | "createImage"
> {
  /** The sandbox ID. */
  readonly sandboxId: Effect.Effect<string, never, RuntimeContext>;
  /** The sandbox name. */
  readonly name: Effect.Effect<string, never, RuntimeContext>;
  /** The region the sandbox runs in. */
  readonly regionId: Effect.Effect<string, never, RuntimeContext>;
  /** The base URL of the sandbox's toolbox API, when Daytona reported one. */
  readonly toolboxProxyUrl: Effect.Effect<string | undefined, never, RuntimeContext>;
}

/** What a handle needs to know about its sandbox. */
export interface SandboxIdentity {
  /** The sandbox ID. */
  readonly id: string;
  /** The sandbox name. */
  readonly name: string;
  /** The region the sandbox runs in. */
  readonly regionId: string;
  /** The base URL of the sandbox's toolbox API, when known. */
  readonly toolboxProxyUrl?: string | null;
  /**
   * A sandbox access token for toolbox calls.
   * @default one minted from the binding's key on first use
   */
  readonly sandboxToken?: Redacted.Redacted<string>;
}

type Runner = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;

/** A handle's methods, without the identity fields. */
export type SandboxMethods = Omit<
  DaytonaSandbox,
  "sandboxId" | "name" | "regionId" | "toolboxProxyUrl"
>;

/** Open the sandbox events socket in the caller's scope. */
export const connectSandboxEvents = (options?: events.ConnectSandboxEventsOptions) =>
  Effect.map(Layer.build(events.connect(options)), (context): SandboxEventsConnection => ({
    region: Context.get(context, events.SandboxEventsConnection).region,
    events: events
      .sandboxEvents()
      .pipe(Stream.mapEffect(Effect.fromResult), Stream.provideContext(context)),
    subscribe: (ids) =>
      events
        .subscribe({ ids: ids.map((id) => (typeof id === "string" ? { id } : id)) })
        .pipe(Effect.provideContext(context)),
    unsubscribe: (ids) =>
      events.unsubscribe({ ids: [...ids] }).pipe(Effect.provideContext(context)),
    ping: events.ping().pipe(Effect.provideContext(context)),
    close: events.close().pipe(Effect.provideContext(context)),
  }));

/** Attach to a process's terminal in the caller's scope. */
const attachPty = (request: Pty.ConnectPtyRequest) =>
  Effect.map(Layer.build(Pty.connect(request)), Context.get(Pty.PtyConnection));

const downloadBytes = (path: string) =>
  filesSvc
    .downloadFile({ path })
    .pipe(Effect.flatMap((response) => Stream.mkUint8Array(response.body)));

/** Web-standard base64 encoder (works in Cloudflare Workers, Deno, Bun, and Node). */
const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

const makeSandboxMethods = (
  identity: Effect.Effect<SandboxIdentity, never, RuntimeContext>,
  run: Runner,
): SandboxMethods => {
  const fixed = Effect.map(identity, (id) => ({ sandbox_id: id.id }));
  const tokenLayers = new Map<
    string,
    Layer.Layer<Credentials, ConfigError, Credentials | HttpClient.HttpClient>
  >();
  const getTokenLayer = (sandboxId: string, toolboxProxyUrl?: string | null) => {
    const key = `${sandboxId}\0${toolboxProxyUrl ?? ""}`;
    let layer = tokenLayers.get(key);
    if (layer === undefined) {
      layer = toolbox.withSandboxToken({
        sandboxId,
        ...(toolboxProxyUrl ? { toolboxProxyUrl } : {}),
      });
      tokenLayers.set(key, layer);
    }
    return layer;
  };

  const runToolbox = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(identity, (sandbox) =>
      sandbox.sandboxToken !== undefined
        ? run(inSandbox(sandbox.id, sandbox.toolboxProxyUrl, sandbox.sandboxToken)(effect))
        : run(effect.pipe(Effect.provide(getTokenLayer(sandbox.id, sandbox.toolboxProxyUrl)))),
    );

  const runSocket = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal), runToolbox);

  const runStream = <A, E, R>(body: Stream.Stream<A, E, R>) =>
    Effect.context<Credentials | HttpClient.HttpClient | Socket.WebSocketConstructor>().pipe(
      Effect.map((context) => Stream.provideContext(body, context)),
      runSocket,
      Stream.unwrap,
    );

  const exec = Effect.fn(function* (command: Command, options?: ExecOptions) {
    const timeoutMs = toMillis(options?.timeout);
    const created = yield* runToolbox(
      processes.createProcess({
        kind: "exec",
        ...(typeof command === "string" ? { shellCommand: command } : { argv: [...command] }),
        cwd: options?.cwd,
        env: options?.env,
        timeoutMs,
        waitMs: Math.min(timeoutMs ?? 30_000, 30_000),
        logs: "text",
        keepLogs: "on_exit_ttl",
      }),
    );
    const terminal: {
      readonly exitCode?: number | null | undefined;
      readonly reason?: processes.Reason | null | undefined;
      readonly signal?: string | null | undefined;
    } =
      created.state === "terminal"
        ? created
        : yield* runToolbox(waitProcessChunked(created.id, { timeoutMs }));
    const exitCode = yield* resolveExitCode(created.id, terminal);
    const logs = yield* runToolbox(collectProcessLogs(created.id, created.logs));
    return {
      exitCode,
      stdout: logs.stdout,
      stderr: logs.stderr,
      result: logs.output,
    } satisfies ExecResult;
  });

  const start = Effect.fn(function* (command: Command, options?: ExecOptions) {
    const timeoutMs = toMillis(options?.timeout);
    const created = yield* runToolbox(
      processes.createProcess({
        kind: "exec",
        ...(typeof command === "string" ? { shellCommand: command } : { argv: [...command] }),
        cwd: options?.cwd,
        env: options?.env,
        stdin: "open",
        timeoutMs,
        keepLogs: "until_cleanup",
      }),
    );
    const processId = created.id;
    const encoder = new TextEncoder();
    return {
      id: processId,
      processId,
      output: runStream(toolbox.streamProcessLogs({ id: processId, encoding: "text" })).pipe(
        Stream.filter(
          (e): e is Extract<toolbox.ProcessLogEvent, { event: "log" }> => e.event === "log",
        ),
        Stream.map((e) => ({
          fd: e.data.channel === "stderr" ? ("stderr" as const) : ("stdout" as const),
          data: encoder.encode(e.data.data),
        })),
      ),
      write: (data: string | Uint8Array) =>
        runToolbox(
          processes.writeProcessStdin({
            id: processId,
            data: typeof data === "string" ? data : encodeBase64(data),
            encoding: typeof data === "string" ? "text" : "base64",
          }),
        ).pipe(Effect.asVoid),
      kill: (signal?: string) =>
        runToolbox(
          processes.signalProcess({
            id: processId,
            signal: signal ?? "SIGKILL",
          }),
        ).pipe(Effect.asVoid),
      wait: runToolbox(waitProcessChunked(processId, { timeoutMs })).pipe(
        Effect.flatMap((r) =>
          resolveExitCode(processId, r).pipe(Effect.map((exitCode) => ({ exitCode }))),
        ),
      ),
    } satisfies SandboxProcess;
  });

  const files: SandboxFiles = {
    read: (path) => runToolbox(downloadBytes(path)),
    readText: (path) =>
      runToolbox(downloadBytes(path)).pipe(Effect.map((bytes) => new TextDecoder().decode(bytes))),
    write: (path, content) =>
      runToolbox(
        filesSvc.uploadFile({
          path,
          file: typeof content === "string" ? new TextEncoder().encode(content) : content,
        }),
      ).pipe(Effect.asVoid),
    list: (path) => runToolbox(filesSvc.listFiles({ path })),
    stat: (path) => runToolbox(filesSvc.getFileInfo({ path })),
    remove: (path) =>
      runToolbox(filesSvc.deleteFile({ path, recursive: "true" })).pipe(Effect.asVoid),
    makeDir: (path, options) =>
      runToolbox(filesSvc.createFolder({ path, mode: options?.mode ?? "755" })).pipe(Effect.asVoid),
    watch: (path, options) =>
      runStream(toolbox.watchFiles({ path, recursive: options?.recursive })),
  };

  const wrapPty = (processId: string, attachment: Pty.PtyConnection["Service"]): PtyConnection => ({
    id: processId,
    output: attachment.output,
    write: attachment.write,
    resize: ({ cols, rows }) => attachment.resize(cols, rows),
    kill: runToolbox(processes.signalProcess({ id: processId, signal: "SIGKILL" })).pipe(
      Effect.asVoid,
    ),
    wait: runToolbox(waitProcessChunked(processId)),
  });

  const pty: SandboxPty = {
    open: (options) =>
      Effect.gen(function* () {
        const created = yield* runToolbox(
          processes.createProcess({
            kind: "pty",
            ...(options?.command === undefined
              ? {}
              : typeof options.command === "string"
                ? { shellCommand: options.command }
                : { argv: [...options.command] }),
            cwd: options?.cwd,
            env: options?.env ? { ...options.env } : undefined,
            terminal: { cols: options?.cols ?? 80, rows: options?.rows ?? 24 },
            keepLogs: "until_cleanup",
          }),
        );
        const attachment = yield* runSocket(attachPty({ id: created.id }));
        return wrapPty(created.id, attachment);
      }),
    attach: (processId, options) =>
      runSocket(attachPty({ id: processId, cursor: options?.cursor })).pipe(
        Effect.map((attachment) => wrapPty(processId, attachment)),
      ),
  };

  const getTcpPort = (port: number) =>
    Effect.flatMap(fixed, ({ sandbox_id }) =>
      run(
        Effect.gen(function* () {
          const preview = yield* previews.createSandboxPreviewUrl({ sandbox_id, port });
          const client = yield* HttpClient.HttpClient;
          const base = preview.url.replace(/\/$/, "");
          const token = reveal(preview.token);
          return {
            port,
            url: preview.url,
            token: Redacted.make(token),
            fetch: Sandbox.portFetch<DaytonaError>((request) =>
              Effect.suspend(() => {
                // User's own deployed sandbox preview endpoint; forward path + query with token.
                const target = new URL(request.url, "http://port");
                return client.execute(
                  request.pipe(
                    HttpClientRequest.setUrl(`${base}${target.pathname}${target.search}`),
                    HttpClientRequest.setHeader("x-daytona-preview-token", token),
                  ),
                );
              }),
            ),
          } satisfies SandboxPreviewPort;
        }),
      ),
    );

  // Scoped runner compatible with `scopeModule` (ConfigError is already part of every toolbox op's error union).
  const toolboxScopeRunner = <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ): Effect.Effect<A, E | ConfigError, RuntimeContext> => runToolbox(effect);

  const scopeToolbox = <M extends object>(mod: M) =>
    scopeModule<M, SandboxFixed, ConfigError>(mod, {}, toolboxScopeRunner);

  return {
    ...scopeModule(pick(sandboxes, SANDBOX_OPERATIONS), fixed, run),
    createSnapshot: (input) =>
      Effect.flatMap(fixed, ({ sandbox_id }) =>
        run(snapshots.createSandboxSnapshot({ sandbox_id, name: input.name })),
      ),
    createImage: (input) =>
      Effect.flatMap(fixed, ({ sandbox_id }) =>
        run(
          images.createSandboxImage({
            sandbox_id,
            name: input?.name,
            idle_expiry_seconds: input?.idle_expiry_seconds,
          }),
        ),
      ),
    watchEvents: () =>
      Effect.flatMap(identity, (sandbox) =>
        run(
          connectSandboxEvents({ initialSubscriptions: [{ id: sandbox.id }] }).pipe(
            Effect.provide(Socket.layerWebSocketConstructorGlobal),
          ),
        ),
      ),
    previews: scopeModule(previews, fixed, run),
    processes: {
      ...scopeToolbox(processes),
      streamProcessLogs: (request) => runStream(toolbox.streamProcessLogs(request)),
      attachPty: (request) => runSocket(attachPty(request)),
    },
    sessions: scopeToolbox(sessions),
    fs: {
      ...scopeToolbox(filesSvc),
      watchFiles: (request) => runStream(toolbox.watchFiles(request)),
      uploadFiles: (request) => runToolbox(toolbox.uploadFiles(request)),
      downloadFiles: (request) => runToolbox(toolbox.downloadFiles(request)),
    },
    git: scopeToolbox(git),
    computerUse: scopeToolbox(computerUse),
    ports: scopeToolbox(ports),
    info: scopeToolbox(info),
    docker: scopeToolbox(docker),
    env: scopeToolbox(envSvc),
    system: scopeToolbox(toolboxSystem),
    volumes: scopeToolbox(toolboxVolumes),
    exec,
    start,
    files,
    pty,
    getTcpPort,
    waitUntilReady: (check, options) => {
      const toolboxPorts = scopeToolbox(ports);
      const probe =
        "port" in check
          ? Effect.map(toolboxPorts.listPorts({}), (r) => r.ports.includes(check.port))
          : Effect.map(exec(check.command, { cwd: check.cwd }), (r) => r.exitCode === 0);
      // Right after boot the toolbox itself may not answer yet: not ready, not a failure.
      const attempt = probe.pipe(Effect.orElseSucceed(() => false));
      const timeout = options?.timeout ?? "2 minutes";
      return attempt.pipe(
        Effect.repeat({
          schedule: Schedule.spaced(options?.interval ?? "1 second"),
          until: (ready) => ready,
        }),
        Effect.asVoid,
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new SandboxNotReady({
                check:
                  "port" in check
                    ? `port ${check.port}`
                    : `command ${typeof check.command === "string" ? check.command : check.command.join(" ")}`,
                timeout: Duration.format(Duration.fromInputUnsafe(timeout)),
              }),
            ),
        }),
      );
    },
  };
};

/** Runtime handle for a sandbox whose identity is already known (e.g. from `CreateSandbox`). */
export const makeSandboxClient = (sandbox: SandboxIdentity, run: Runner): DaytonaSandbox => ({
  ...makeSandboxMethods(Effect.succeed(sandbox), run),
  sandboxId: sandbox.id,
  name: sandbox.name,
  regionId: sandbox.regionId,
  toolboxProxyUrl: sandbox.toolboxProxyUrl ?? undefined,
});

/** Runtime handle for a sandbox declared at deploy (`ConnectSandbox`). */
export const makeConnectedSandbox = (
  identity: Effect.Effect<SandboxIdentity, never, RuntimeContext>,
  run: Runner,
): ConnectedSandbox => {
  const {
    deleteSandbox: _delete,
    createSnapshot: _snapshot,
    createImage: _image,
    ...methods
  } = makeSandboxMethods(identity, run);
  return {
    ...methods,
    sandboxId: Effect.map(identity, (s) => s.id),
    name: Effect.map(identity, (s) => s.name),
    regionId: Effect.map(identity, (s) => s.regionId),
    toolboxProxyUrl: Effect.map(identity, (s) => s.toolboxProxyUrl ?? undefined),
  };
};

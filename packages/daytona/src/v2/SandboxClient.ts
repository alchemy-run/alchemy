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
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as sessions from "@distilled.cloud/daytona/v2/sessions";
import * as snapshots from "@distilled.cloud/daytona/v2/snapshots";
import * as toolbox from "@distilled.cloud/daytona/v2/Toolbox";
import * as toolboxSystem from "@distilled.cloud/daytona/v2/toolbox_system";
import * as toolboxVolumes from "@distilled.cloud/daytona/v2/toolbox_volumes";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Sandbox from "alchemy/Sandbox";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as Layer from "effect/Layer";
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

/** Operations of the v2 sandboxes service that act on one sandbox (excluding project-secret reads/writes). */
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
] as const;

type SandboxOperations = Pick<typeof sandboxes, (typeof SANDBOX_OPERATIONS)[number]>;

/** Every error a handle's shared `alchemy/Sandbox` calls can fail with. */
export type DaytonaV2Error =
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
  | toolbox.ToolboxSocketError
  | toolbox.ToolboxStreamError
  | HttpClientError.HttpClientError;

/** Result of `exec`: exit code, stdout, stderr, and combined output. */
export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly result: string;
}

/** Options for `exec` and `start`. */
export type ExecOptions = Omit<Sandbox.ExecOptions, "stdin">;

/** Command as a shell string or an argument vector run directly without a shell. */
export type Command = Sandbox.Command;

/** A running v2 process started via `start`. */
export interface SandboxProcess extends Sandbox.Process<DaytonaV2Error> {
  /** Daytona v2 process ID. */
  readonly processId: string;
}

/** Files API on a Daytona v2 sandbox handle. */
export interface SandboxFiles extends Sandbox.Files<DaytonaV2Error, filesSvc.FileInfo> {
  /** Delete a file or directory recursively. */
  remove(path: string): Effect.Effect<void, DaytonaV2Error, RuntimeContext>;
  /** Create a directory and its parents, with optional octal `mode`. */
  makeDir(
    path: string,
    options?: { readonly mode?: string },
  ): Effect.Effect<void, DaytonaV2Error, RuntimeContext>;
  /** Watch a directory for filesystem changes as SSE events. */
  watch(
    path: string,
    options?: { readonly recursive?: boolean },
  ): Stream.Stream<
    toolbox.WatchFilesEvent,
    toolbox.ToolboxStreamError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext
  >;
}

/** Options for `pty.open`. */
export interface PtyOpenOptions {
  /** Optional command to run in the PTY instead of the user's default shell. */
  readonly command?: Command;
  /** @default 80 */
  readonly cols?: number;
  /** @default 24 */
  readonly rows?: number;
  /** Working directory. */
  readonly cwd?: string;
  /** Environment variables. */
  readonly env?: Readonly<Record<string, string>>;
}

/** An open Daytona v2 PTY connection. */
export interface PtyConnection extends Sandbox.PtyConnection<DaytonaV2Error> {
  /** Send SIGKILL to the PTY process. */
  readonly kill: Effect.Effect<void, DaytonaV2Error, RuntimeContext>;
  /** Wait for the PTY process to exit. */
  readonly wait: Effect.Effect<processes.ExitResult, DaytonaV2Error, RuntimeContext>;
}

/** Terminals API on a Daytona v2 sandbox handle. */
export interface SandboxPty extends Sandbox.Pty<DaytonaV2Error, PtyOpenOptions | undefined> {
  open(
    options?: PtyOpenOptions,
  ): Effect.Effect<PtyConnection, DaytonaV2Error, RuntimeContext | Scope.Scope>;
  /** Attach to an existing PTY process by ID. */
  attach(
    processId: string,
    options?: { readonly cursor?: string },
  ): Effect.Effect<PtyConnection, DaytonaV2Error, RuntimeContext | Scope.Scope>;
}

/** Streaming and WebSocket process methods exposed under `sandbox.processes`. */
export interface SandboxProcessStreams {
  streamProcessLogs(
    request: toolbox.StreamProcessLogsRequest,
  ): Stream.Stream<
    toolbox.ProcessLogEvent,
    toolbox.ToolboxStreamError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext
  >;
  attachPty(
    request: toolbox.AttachPtyRequest,
  ): Effect.Effect<
    toolbox.PtyAttachment,
    toolbox.ToolboxSocketError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext | Scope.Scope
  >;
}

/** Bulk transfer and directory watch methods exposed under `sandbox.fs`. */
export interface SandboxBulkFiles {
  watchFiles(
    request: toolbox.WatchFilesRequest,
  ): Stream.Stream<
    toolbox.WatchFilesEvent,
    toolbox.ToolboxStreamError | toolbox.ToolboxSetupError | InvalidInput,
    RuntimeContext
  >;
  uploadFiles(
    request: toolbox.UploadFilesRequest,
  ): Effect.Effect<toolbox.BulkUploadResponse, toolbox.BulkTransferError, RuntimeContext>;
  downloadFiles(request: {
    readonly paths: ReadonlyArray<string>;
  }): Effect.Effect<
    ReadonlyArray<toolbox.DownloadFileResult>,
    toolbox.BulkTransferError,
    RuntimeContext
  >;
}

/** A preview port on a Daytona v2 sandbox. */
export interface SandboxPreviewPort extends Sandbox.SandboxPort<DaytonaV2Error> {
  readonly port: number;
  readonly url: string;
  readonly token: Redacted.Redacted<string>;
}

/**
 * Runtime client for one Daytona v2 sandbox. Exposes every v2 sandbox
 * lifecycle operation, preview management, snapshot/image capture, the full
 * v2 toolbox (`processes`, `sessions`, `fs`, `git`, `computerUse`, `ports`,
 * `info`, `docker`, `env`, `system`, `volumes`), sandbox state events, and
 * Alchemy's cross-provider `alchemy/Sandbox` methods (`exec`, `start`,
 * `files`, `pty`, `getTcpPort`).
 */
export interface DaytonaV2Sandbox
  extends
    ScopedModule<SandboxOperations>,
    Sandbox.SandboxExec<DaytonaV2Error, ExecResult, ExecOptions>,
    Sandbox.SandboxProcesses<DaytonaV2Error, ExecOptions>,
    Sandbox.SandboxFiles<DaytonaV2Error, filesSvc.FileInfo>,
    Sandbox.SandboxPty<DaytonaV2Error, PtyOpenOptions | undefined>,
    Sandbox.SandboxPorts<DaytonaV2Error, SandboxPreviewPort> {
  /** Sandbox ID. */
  readonly sandboxId: string;
  /** Sandbox name. */
  readonly name: string;
  /** Sandbox region ID. */
  readonly regionId: string;
  /** Sandbox toolbox proxy URL, if reported. */
  readonly toolboxProxyUrl: string | undefined;
  /** Capture a full memory+disk snapshot of this sandbox. */
  readonly createSnapshot: (input: {
    readonly name: string;
  }) => Effect.Effect<
    snapshots.AsyncOperation,
    snapshots.CreateSandboxSnapshotError,
    RuntimeContext
  >;
  /** Capture this sandbox's filesystem as a reusable image. */
  readonly createImage: (input?: {
    readonly name?: string | null;
    readonly idle_expiry_seconds?: number | null;
  }) => Effect.Effect<images.AsyncOperation, images.CreateSandboxImageError, RuntimeContext>;
  /** Subscribe to real-time sandbox state events over WebSocket. */
  watchEvents(): Effect.Effect<
    events.SandboxEventsConnection,
    events.SandboxEventsError | events.ConnectSandboxEventsError,
    RuntimeContext | Scope.Scope
  >;
  /** Exposed preview ports and signed preview URLs. */
  readonly previews: ScopedModule<typeof previews>;
  /** Processes, SSE log streaming, and WebSocket PTY attach. */
  readonly processes: ScopedModule<typeof processes> & SandboxProcessStreams;
  /** Stateful code interpreter sessions. */
  readonly sessions: ScopedModule<typeof sessions>;
  /** Files, directory watching, and multipart bulk transfer. */
  readonly fs: ScopedModule<typeof filesSvc> & SandboxBulkFiles;
  /** Git operations inside the sandbox. */
  readonly git: ScopedModule<typeof git>;
  /** Linux desktop computer-use automation. */
  readonly computerUse: ScopedModule<typeof computerUse>;
  /** Listening TCP ports inside the sandbox. */
  readonly ports: ScopedModule<typeof ports>;
  /** Sandbox working directory and daemon version. */
  readonly info: ScopedModule<typeof info>;
  /** In-sandbox Docker daemon status. */
  readonly docker: ScopedModule<typeof docker>;
  /** Runtime environment variable updates inside the sandbox. */
  readonly env: ScopedModule<typeof envSvc>;
  /** In-sandbox system CPU/memory/disk metrics. */
  readonly system: ScopedModule<typeof toolboxSystem>;
  /** In-sandbox volume refresh (`pullVolume`). */
  readonly volumes: ScopedModule<typeof toolboxVolumes>;
  exec(
    command: Command,
    options?: ExecOptions,
  ): Effect.Effect<ExecResult, DaytonaV2Error, RuntimeContext>;
  start(
    command: Command,
    options?: ExecOptions,
  ): Effect.Effect<SandboxProcess, DaytonaV2Error, RuntimeContext | Scope.Scope>;
  readonly files: SandboxFiles;
  readonly pty: SandboxPty;
  getTcpPort(port: number): Effect.Effect<SandboxPreviewPort, DaytonaV2Error, RuntimeContext>;
  /**
   * Wait until the sandbox can serve: a TCP `port` (3000-9999) is listening,
   * or a `command` exits `0`. `running` only means the machine booted; a server
   * the image's entrypoint or your program starts comes up after that.
   */
  waitUntilReady(
    check: { readonly port: number } | { readonly command: Command; readonly cwd?: string },
    options?: {
      /** @default "2 minutes" */
      readonly timeout?: Duration.Input;
      /** @default "1 second" */
      readonly interval?: Duration.Input;
    },
  ): Effect.Effect<void, SandboxNotReady, RuntimeContext>;
}

/** The check `waitUntilReady` was given never passed in time. */
export class SandboxNotReady extends Data.TaggedError("DaytonaV2.SandboxNotReady")<{
  readonly check: string;
  readonly timeout: string;
}> {
  override get message() {
    return `Daytona v2 sandbox not ready: ${this.check} did not pass within ${this.timeout}`;
  }
}

/**
 * Runtime handle for a deployed `DaytonaV2.Sandbox` (`ConnectSandbox`). The
 * stack owns the sandbox, so the handle can't delete it; capture snapshots
 * and images with `CreateSnapshot` / `CreateImage`.
 */
export interface ConnectedSandbox extends Omit<
  DaytonaV2Sandbox,
  | "sandboxId"
  | "name"
  | "regionId"
  | "toolboxProxyUrl"
  | "deleteSandbox"
  | "createSnapshot"
  | "createImage"
> {
  readonly sandboxId: Effect.Effect<string, never, RuntimeContext>;
  readonly name: Effect.Effect<string, never, RuntimeContext>;
  readonly regionId: Effect.Effect<string, never, RuntimeContext>;
  readonly toolboxProxyUrl: Effect.Effect<string | undefined, never, RuntimeContext>;
}

export interface SandboxIdentity {
  readonly id: string;
  readonly name: string;
  readonly regionId: string;
  readonly toolboxProxyUrl?: string | null;
  readonly sandboxToken?: Redacted.Redacted<string>;
}

type Runner = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;

export type SandboxMethods = Omit<
  DaytonaV2Sandbox,
  "sandboxId" | "name" | "regionId" | "toolboxProxyUrl"
>;

const downloadBytes = (path: string) =>
  filesSvc
    .downloadFile({ path })
    .pipe(Effect.flatMap((response) => Stream.mkUint8Array(response.body)));

const unredact = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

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
    runToolbox(Effect.provide(effect, Socket.layerWebSocketConstructorGlobal));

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

  const wrapPty = (processId: string, attachment: toolbox.PtyAttachment): PtyConnection => ({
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
        const attachment = yield* runSocket(toolbox.attachPty({ id: created.id }));
        return wrapPty(created.id, attachment);
      }),
    attach: (processId, options) =>
      runSocket(toolbox.attachPty({ id: processId, cursor: options?.cursor })).pipe(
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
          const token = unredact(preview.token);
          return {
            port,
            url: preview.url,
            token: Redacted.make(token),
            fetch: Sandbox.portFetch<DaytonaV2Error>((request) =>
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
          events
            .connectSandboxEvents({
              initialSubscriptions: [{ id: sandbox.id }],
            })
            .pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal)),
        ),
      ),
    previews: scopeModule(previews, fixed, run),
    processes: {
      ...scopeToolbox(processes),
      streamProcessLogs: (request) => runStream(toolbox.streamProcessLogs(request)),
      attachPty: (request) => runSocket(toolbox.attachPty(request)),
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
export const makeSandboxClient = (sandbox: SandboxIdentity, run: Runner): DaytonaV2Sandbox => ({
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

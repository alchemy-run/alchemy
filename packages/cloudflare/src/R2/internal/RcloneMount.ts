import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ChildProcess } from "effect/process";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

/** Default container/sandbox mount path for R2 mounts. */
export const DEFAULT_MOUNT_PATH = "/mnt/r2";

/** Default rclone VFS cache mode: full chunked range caching for fast random seeks. */
export const DEFAULT_VFS_CACHE_MODE = "full" as const;

/** Default cap on local SSD space consumed by rclone's VFS cache. */
export const DEFAULT_VFS_CACHE_MAX_SIZE = "512M";

/** Default initial range-read chunk size for VFS reads (PDF xref / tail seeks). */
export const DEFAULT_VFS_READ_CHUNK_SIZE = "4M";

/** Default maximum range-read chunk growth limit. */
export const DEFAULT_VFS_READ_CHUNK_SIZE_LIMIT = "64M";

/** Default directory metadata cache TTL. */
export const DEFAULT_DIR_CACHE_TIME = "30s";

/** Default polling interval while waiting for the FUSE mountpoint to register. */
export const DEFAULT_READY_POLL_INTERVAL = Duration.millis(100);

/** Default readiness check cap (300 x 100ms = 30s). */
export const DEFAULT_READY_MAX_ATTEMPTS = 300;

/** Base delay between unexpected-exit restarts. */
export const DEFAULT_RESTART_BASE_DELAY = Duration.millis(250);

/** Maximum consecutive restarts after unexpected rclone exit. */
export const DEFAULT_MAX_RESTARTS = 5;

/** Mount modes supported by {@link buildRcloneMountSpec}. */
export type RcloneMountMode = "read-only" | "read-write";

/** VFS cache modes supported by `rclone mount`. */
export type RcloneVfsCacheMode = "off" | "minimal" | "writes" | "full";

/** Credentials passed to {@link buildRcloneMountSpec}. */
export interface RcloneMountCredentials {
  readonly endpoint: string;
  readonly bucketName: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: Redacted.Redacted<string> | string;
  readonly sessionToken?: Redacted.Redacted<string> | string;
}

/** Input options for {@link buildRcloneMountSpec}. */
export interface BuildRcloneMountSpecInput {
  readonly credentials: RcloneMountCredentials;
  readonly path?: string;
  readonly prefix?: string;
  readonly mode?: RcloneMountMode;
  readonly cacheMode?: RcloneVfsCacheMode;
  readonly cacheMaxSize?: string;
  readonly readChunkSize?: string;
  readonly readChunkSizeLimit?: string;
  readonly dirCacheTime?: string;
  readonly cacheDir?: string;
}

/** Pure specification for launching an `rclone mount` process. */
export interface RcloneMountSpec {
  readonly path: string;
  readonly target: string;
  readonly mode: RcloneMountMode;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, string | Redacted.Redacted<string>>;
  readonly key: string;
}

/** Internal mount errors mapped to public `Cloudflare.R2.*` errors in `MountBucket.ts`. */
export class RcloneMountFailed extends Data.TaggedError("RcloneMountFailed")<{
  readonly bucket: string;
  readonly path: string;
  readonly exitCode: number;
  readonly stderr: string;
}> {}

export class RcloneMountNotSupported extends Data.TaggedError("RcloneMountNotSupported")<{
  readonly message: string;
}> {}

export class RcloneMountConflict extends Data.TaggedError("RcloneMountConflict")<{
  readonly path: string;
  readonly message: string;
}> {}

export type RcloneMountError = RcloneMountFailed | RcloneMountNotSupported | RcloneMountConflict;

const toRedacted = (value: Redacted.Redacted<string> | string): Redacted.Redacted<string> =>
  Redacted.isRedacted(value) ? value : Redacted.make(value);

/** Normalize an optional key prefix, trimming leading and trailing slashes. */
export const normalizePrefix = (prefix: string | undefined): string | undefined => {
  if (prefix === undefined) return undefined;
  const trimmed = prefix.replace(/^\/+|\/+$/g, "");
  return trimmed.length === 0 ? undefined : trimmed;
};

/** Normalize a mount path by stripping trailing slashes (except root `/`). */
export const normalizeMountPath = (path: string): string =>
  path.length > 1 ? path.replace(/\/+$/, "") : path;

/**
 * Build the `rclone mount` arguments, `RCLONE_CONFIG_R2_*` environment
 * variables, and conflict-detection key for an R2 bucket or prefix.
 *
 * Credentials travel exclusively via `env` (`Redacted` for secrets), never in
 * CLI arguments or config files.
 *
 * NOT exported from `index.ts`.
 */
export const buildRcloneMountSpec = (input: BuildRcloneMountSpecInput): RcloneMountSpec => {
  const path = normalizeMountPath(input.path ?? DEFAULT_MOUNT_PATH);
  const prefix = normalizePrefix(input.prefix);
  const mode: RcloneMountMode = input.mode ?? "read-only";
  const cacheMode: RcloneVfsCacheMode = input.cacheMode ?? DEFAULT_VFS_CACHE_MODE;
  const cacheMaxSize = input.cacheMaxSize ?? DEFAULT_VFS_CACHE_MAX_SIZE;
  const readChunkSize = input.readChunkSize ?? DEFAULT_VFS_READ_CHUNK_SIZE;
  const readChunkSizeLimit = input.readChunkSizeLimit ?? DEFAULT_VFS_READ_CHUNK_SIZE_LIMIT;
  const dirCacheTime = input.dirCacheTime ?? DEFAULT_DIR_CACHE_TIME;

  const target = prefix
    ? `r2:${input.credentials.bucketName}/${prefix}`
    : `r2:${input.credentials.bucketName}`;

  const args: string[] = [
    "mount",
    target,
    path,
    "--config=/dev/null",
    ...(mode === "read-only" ? ["--read-only"] : []),
    "--vfs-cache-mode",
    cacheMode,
    "--vfs-cache-max-size",
    cacheMaxSize,
    "--vfs-read-chunk-size",
    readChunkSize,
    "--vfs-read-chunk-size-limit",
    readChunkSizeLimit,
    "--dir-cache-time",
    dirCacheTime,
    ...(input.cacheDir !== undefined ? ["--cache-dir", input.cacheDir] : []),
  ];

  const env: Record<string, string | Redacted.Redacted<string>> = {
    RCLONE_CONFIG_R2_TYPE: "s3",
    RCLONE_CONFIG_R2_PROVIDER: "Cloudflare",
    RCLONE_CONFIG_R2_REGION: input.credentials.region,
    RCLONE_CONFIG_R2_ENDPOINT: input.credentials.endpoint,
    RCLONE_CONFIG_R2_ACCESS_KEY_ID: input.credentials.accessKeyId,
    RCLONE_CONFIG_R2_SECRET_ACCESS_KEY: toRedacted(input.credentials.secretAccessKey),
    RCLONE_CONFIG_R2_NO_CHECK_BUCKET: "true",
    RCLONE_CONFIG_R2_ENV_AUTH: "false",
  };
  if (input.credentials.sessionToken !== undefined) {
    env.RCLONE_CONFIG_R2_SESSION_TOKEN = toRedacted(input.credentials.sessionToken);
  }

  const key = JSON.stringify({
    target,
    endpoint: input.credentials.endpoint,
    mode,
    cacheMode,
    cacheMaxSize,
    readChunkSize,
    readChunkSizeLimit,
    dirCacheTime,
    cacheDir: input.cacheDir ?? null,
  });

  return { path, target, mode, args, env, key };
};

const unescapeProcMountField = (raw: string): string =>
  raw
    .replaceAll("\\040", " ")
    .replaceAll("\\011", "\t")
    .replaceAll("\\012", "\n")
    .replaceAll("\\134", "\\");

/** Check whether `mountPath` is currently mounted in `/proc/mounts`. */
export const isPathMounted = (
  fsOption: Option.Option<FileSystem.FileSystem>,
  mountPath: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (Option.isNone(fsOption)) return false;
    const normalized = normalizeMountPath(mountPath);
    const contents = yield* fsOption.value
      .readFileString("/proc/mounts")
      .pipe(Effect.orElseSucceed(() => ""));
    if (contents.length === 0) return false;
    for (const line of contents.split("\n")) {
      if (line.length === 0) continue;
      const parts = line.split(" ");
      if (parts.length < 2) continue;
      const candidate = normalizeMountPath(unescapeProcMountField(parts[1]!));
      if (candidate === normalized) return true;
    }
    return false;
  });

const runCommandOnce = (
  spawner: ChildProcessSpawner["Service"],
  command: string,
  args: ReadonlyArray<string>,
): Effect.Effect<{ readonly exitCode: number; readonly stderr: string }> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          extendEnv: true,
          shell: false,
          forceKillAfter: "2 seconds",
        }),
      );
      let stderr = "";
      const reader = yield* handle.stderr.pipe(
        Stream.decodeText,
        Stream.runForEach((chunk) => Effect.sync(() => void (stderr += chunk))),
        Effect.forkScoped,
      );
      const maybeCode = yield* handle.exitCode.pipe(Effect.timeoutOption("5 seconds"));
      const exitCode = Option.isSome(maybeCode)
        ? Number(maybeCode.value)
        : yield* handle.kill().pipe(Effect.ignore, Effect.as(124));
      yield* Fiber.join(reader).pipe(Effect.timeoutOption("1 second"), Effect.ignore);
      return { exitCode, stderr };
    }),
  ).pipe(Effect.catch((cause) => Effect.succeed({ exitCode: 127, stderr: String(cause) })));

const UNMOUNT_ATTEMPTS: ReadonlyArray<
  readonly [command: string, args: (path: string) => string[]]
> = [
  ["fusermount3", (path) => ["-u", path]],
  ["fusermount3", (path) => ["-uz", path]],
  ["fusermount", (path) => ["-uz", path]],
  ["umount", (path) => ["-l", path]],
];

/** Attempt FUSE / VFS unmount using available Linux unmount utilities. */
export const unmountPath = (
  spawner: ChildProcessSpawner["Service"],
  path: string,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (const [command, buildArgs] of UNMOUNT_ATTEMPTS) {
      const result = yield* runCommandOnce(spawner, command, buildArgs(path));
      if (result.exitCode === 0) return;
    }
  });

interface HeldMount {
  readonly key: string;
  readonly stopping: Ref.Ref<boolean>;
  readonly scope: Scope.Closeable;
  users: number;
}

/** Injectable dependencies for testing {@link makeRcloneMountManager}. */
export interface RcloneMountManagerDeps {
  readonly isMounted?: (path: string) => Effect.Effect<boolean>;
  readonly readyPollInterval?: Duration.Input;
  readonly readyMaxAttempts?: number;
  readonly restartBaseDelay?: Duration.Input;
  readonly maxRestarts?: number;
}

/** Process-wide reference-counted manager for supervised `rclone mount` instances. */
export interface RcloneMountManager {
  mount(
    spawner: Option.Option<ChildProcessSpawner["Service"]>,
    spec: RcloneMountSpec,
    bucketName: string,
  ): Effect.Effect<string, RcloneMountError, Scope.Scope>;
}

/**
 * Create a reference-counted, supervised `rclone mount` manager.
 *
 * NOT exported from `index.ts`.
 */
export const makeRcloneMountManager = (
  fsOption: Option.Option<FileSystem.FileSystem>,
  deps?: RcloneMountManagerDeps,
): Effect.Effect<RcloneMountManager> =>
  Effect.gen(function* () {
    const lock = yield* Semaphore.make(1);
    const byPath = new Map<string, HeldMount>();
    const checkMounted = deps?.isMounted ?? ((path: string) => isPathMounted(fsOption, path));
    const readyPollInterval = deps?.readyPollInterval ?? DEFAULT_READY_POLL_INTERVAL;
    const readyMaxAttempts = deps?.readyMaxAttempts ?? DEFAULT_READY_MAX_ATTEMPTS;
    const restartBaseDelay = deps?.restartBaseDelay ?? DEFAULT_RESTART_BASE_DELAY;
    const maxRestarts = deps?.maxRestarts ?? DEFAULT_MAX_RESTARTS;

    const runRcloneAttempt = (
      spawner: ChildProcessSpawner["Service"],
      spec: RcloneMountSpec,
      onSpawned?: Deferred.Deferred<void>,
    ): Effect.Effect<{ readonly exitCode: number; readonly stderr: string }> =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make("rclone", spec.args, {
              env: spec.env,
              extendEnv: true,
              shell: false,
              forceKillAfter: "3 seconds",
            }),
          );
          if (onSpawned !== undefined) {
            yield* Deferred.succeed(onSpawned, undefined).pipe(Effect.ignore);
          }
          let stderr = "";
          const reader = yield* handle.stderr.pipe(
            Stream.decodeText,
            Stream.runForEach((chunk) => Effect.sync(() => void (stderr += chunk))),
            Effect.forkScoped,
          );
          const exitCode = yield* handle.exitCode;
          yield* Fiber.join(reader).pipe(Effect.timeoutOption("1 second"), Effect.ignore);
          return { exitCode: Number(exitCode), stderr };
        }),
      ).pipe(Effect.catch((cause) => Effect.succeed({ exitCode: 127, stderr: String(cause) })));

    return {
      mount: (spawner, spec, bucketName) =>
        Effect.gen(function* () {
          if (Option.isNone(spawner)) {
            return yield* new RcloneMountNotSupported({
              message:
                "Cloudflare.R2.MountBucket needs a host that can run processes and FUSE (a Daytona Sandbox, Cloudflare Container, ECS task, or VM).",
            });
          }

          yield* Effect.acquireRelease(
            Effect.gen(function* () {
              const held = byPath.get(spec.path);
              if (held !== undefined) {
                if (held.key !== spec.key) {
                  return yield* new RcloneMountConflict({
                    path: spec.path,
                    message: `${spec.path} is already mounted with a different R2 target or options`,
                  });
                }
                held.users++;
                return;
              }

              const mkdirResult = yield* runCommandOnce(spawner.value, "mkdir", ["-p", spec.path]);
              if (mkdirResult.exitCode !== 0) {
                return yield* new RcloneMountFailed({
                  bucket: bucketName,
                  path: spec.path,
                  exitCode: mkdirResult.exitCode,
                  stderr: mkdirResult.stderr,
                });
              }

              // Mount lifecycle lives in its own scope rather than the first
              // caller's scope so closing one concurrent handle leaves shared
              // mounts alive until the last user closes.
              const mountScope = yield* Scope.make();
              const ready = yield* Deferred.make<void, RcloneMountFailed>();
              const firstSpawned = yield* Deferred.make<void>();
              const stopping = yield* Ref.make(false);
              let lastStderr = "";

              yield* Effect.gen(function* () {
                let consecutiveRestarts = 0;
                while (true) {
                  const startedAt = yield* Clock.currentTimeMillis;
                  const result = yield* runRcloneAttempt(spawner.value, spec, firstSpawned);
                  lastStderr = result.stderr;

                  const readyDone = yield* Deferred.isDone(ready);
                  if (!readyDone) {
                    yield* Deferred.fail(
                      ready,
                      new RcloneMountFailed({
                        bucket: bucketName,
                        path: spec.path,
                        exitCode: result.exitCode,
                        stderr: result.stderr,
                      }),
                    ).pipe(Effect.ignore);
                    return;
                  }

                  if (yield* Ref.get(stopping)) return;

                  const ranMs = (yield* Clock.currentTimeMillis) - startedAt;
                  if (ranMs >= 30_000) consecutiveRestarts = 0;
                  consecutiveRestarts++;
                  if (consecutiveRestarts > maxRestarts) return;

                  yield* unmountPath(spawner.value, spec.path);
                  const baseMs = Duration.toMillis(Duration.fromInputUnsafe(restartBaseDelay));
                  const delayMs = baseMs * 2 ** (consecutiveRestarts - 1);
                  yield* Effect.sleep(Duration.millis(delayMs));
                }
              }).pipe(Effect.forkIn(mountScope));

              const poller = Effect.gen(function* () {
                yield* Deferred.await(firstSpawned);
                for (let attempt = 0; attempt < readyMaxAttempts; attempt++) {
                  if (yield* checkMounted(spec.path)) {
                    yield* Deferred.succeed(ready, undefined).pipe(Effect.ignore);
                    return;
                  }
                  yield* Effect.sleep(readyPollInterval);
                }
                return yield* new RcloneMountFailed({
                  bucket: bucketName,
                  path: spec.path,
                  exitCode: 124,
                  stderr: `Timed out waiting for rclone mount at ${spec.path}${
                    lastStderr.trim().length > 0 ? `: ${lastStderr.trim()}` : ""
                  }`,
                });
              });

              yield* Effect.raceFirst(poller, Deferred.await(ready)).pipe(
                Effect.onError(() =>
                  Effect.gen(function* () {
                    yield* Ref.set(stopping, true);
                    yield* Scope.close(mountScope, Exit.void).pipe(Effect.ignore);
                    yield* unmountPath(spawner.value, spec.path);
                  }),
                ),
              );

              byPath.set(spec.path, {
                key: spec.key,
                stopping,
                scope: mountScope,
                users: 1,
              });
            }).pipe(lock.withPermits(1)),
            () =>
              Effect.gen(function* () {
                const held = byPath.get(spec.path);
                if (held === undefined) return;
                held.users--;
                if (held.users > 0) return;
                byPath.delete(spec.path);
                yield* Ref.set(held.stopping, true);
                yield* Scope.close(held.scope, Exit.void).pipe(Effect.ignore);
                yield* unmountPath(spawner.value, spec.path);
              }).pipe(lock.withPermits(1)),
          );

          return spec.path;
        }),
    };
  });

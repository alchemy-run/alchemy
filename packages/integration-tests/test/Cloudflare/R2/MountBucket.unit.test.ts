import {
  buildRcloneMountSpec,
  makeRcloneMountManager,
  normalizePrefix,
} from "@alchemy.run/cloudflare/R2/internal/RcloneMount";
import { r2MountCapability } from "@alchemy.run/cloudflare/R2/MountBucket";
import { MOUNT_SUPPORT } from "@alchemy.run/daytona/internal/Derived";
import { expect, it } from "@alchemy.run/test";
import { checkMountSupport } from "alchemy/Mount";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

const unitTags = ["unit", "provider:cloudflare", "provider:cloudflare:r2", "local"];

interface SpawnedRecord {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env:
    | Readonly<Record<string, string | Redacted.Redacted<string> | undefined>>
    | undefined;
}

const makeFakeHandle = (options: {
  readonly exitDeferred: Deferred.Deferred<ChildProcessSpawner.ExitCode>;
  readonly stderrText?: string;
  readonly onKill?: () => void;
}): ChildProcessSpawner.ChildProcessHandle =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(4242),
    exitCode: Deferred.await(options.exitDeferred),
    exitStatus: Effect.map(Deferred.await(options.exitDeferred), (code) => ({
      _tag: "Exited",
      code,
    })),
    isRunning: Effect.map(Deferred.isDone(options.exitDeferred), (done) => !done),
    kill: () =>
      Effect.sync(() => {
        options.onKill?.();
      }).pipe(
        Effect.andThen(Deferred.succeed(options.exitDeferred, ChildProcessSpawner.ExitCode(0))),
        Effect.asVoid,
      ),
    stdin: undefined as unknown as ChildProcessSpawner.ChildProcessHandle["stdin"],
    stdout: Stream.empty,
    stderr: options.stderrText
      ? Stream.succeed(new TextEncoder().encode(options.stderrText))
      : Stream.empty,
    all: options.stderrText
      ? Stream.succeed(new TextEncoder().encode(options.stderrText))
      : Stream.empty,
    getInputFd: () => undefined as unknown as ChildProcessSpawner.ChildProcessHandle["stdin"],
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });

it.effect(
  "buildRcloneMountSpec normalizes prefixes, redacts env secrets, and sets read-only VFS cache defaults",
  () =>
    Effect.sync(() => {
      expect(normalizePrefix("/projects/acme/")).toBe("projects/acme");
      expect(normalizePrefix("///")).toBeUndefined();

      const spec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct123.eu.r2.cloudflarestorage.com",
          bucketName: "plana-assets",
          region: "auto",
          accessKeyId: "temp-key",
          secretAccessKey: Redacted.make("super-secret-key"),
          sessionToken: Redacted.make("super-session-token"),
        },
        path: "/mnt/r2/",
        prefix: "/projects/acme/",
      });

      expect(spec.path).toBe("/mnt/r2");
      expect(spec.target).toBe("r2:plana-assets/projects/acme");
      expect(spec.mode).toBe("read-only");
      expect(spec.args).toEqual([
        "mount",
        "r2:plana-assets/projects/acme",
        "/mnt/r2",
        "--config=/dev/null",
        "--read-only",
        "--vfs-cache-mode",
        "full",
        "--vfs-cache-max-size",
        "512M",
        "--vfs-read-chunk-size",
        "4M",
        "--vfs-read-chunk-size-limit",
        "64M",
        "--dir-cache-time",
        "30s",
      ]);
      // Secrets must live strictly in Redacted env entries and never in CLI args.
      expect(spec.args.join(" ")).not.toContain("super-secret-key");
      expect(spec.args.join(" ")).not.toContain("super-session-token");

      expect(spec.env.RCLONE_CONFIG_R2_TYPE).toBe("s3");
      expect(spec.env.RCLONE_CONFIG_R2_PROVIDER).toBe("Cloudflare");
      expect(spec.env.RCLONE_CONFIG_R2_REGION).toBe("auto");
      expect(spec.env.RCLONE_CONFIG_R2_ENDPOINT).toBe(
        "https://acct123.eu.r2.cloudflarestorage.com",
      );
      expect(spec.env.RCLONE_CONFIG_R2_ACCESS_KEY_ID).toBe("temp-key");
      expect(spec.env.RCLONE_CONFIG_R2_NO_CHECK_BUCKET).toBe("true");
      expect(Redacted.isRedacted(spec.env.RCLONE_CONFIG_R2_SECRET_ACCESS_KEY)).toBe(true);
      expect(
        Redacted.value(spec.env.RCLONE_CONFIG_R2_SECRET_ACCESS_KEY as Redacted.Redacted<string>),
      ).toBe("super-secret-key");
      expect(Redacted.isRedacted(spec.env.RCLONE_CONFIG_R2_SESSION_TOKEN)).toBe(true);
      expect(
        Redacted.value(spec.env.RCLONE_CONFIG_R2_SESSION_TOKEN as Redacted.Redacted<string>),
      ).toBe("super-session-token");

      const rwSpec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct123.r2.cloudflarestorage.com",
          bucketName: "plana-assets",
          region: "auto",
          accessKeyId: "temp-key",
          secretAccessKey: "plain-secret",
        },
        mode: "read-write",
        cacheMaxSize: "1G",
        readChunkSize: "8M",
        cacheDir: "/tmp/rclone-cache",
      });
      expect(rwSpec.args).not.toContain("--read-only");
      expect(rwSpec.args).toContain("--cache-dir");
      expect(rwSpec.args).toContain("/tmp/rclone-cache");
      expect(rwSpec.env.RCLONE_CONFIG_R2_SESSION_TOKEN).toBeUndefined();
    }),
  { tags: unitTags },
);

it.effect(
  "r2MountCapability passes Daytona MOUNT_SUPPORT and fails hosts without FUSE",
  () =>
    Effect.sync(() => {
      expect(MOUNT_SUPPORT.fuse).toBe(true);
      expect(
        checkMountSupport("Daytona.Sandbox", [r2MountCapability], MOUNT_SUPPORT),
      ).toBeUndefined();

      const unsupported = checkMountSupport("Modal.Sandbox", [r2MountCapability], {
        fuse: false,
        nfs: false,
      });
      expect(unsupported?._tag).toBe("MountUnsupported");
      expect(unsupported?.requirement).toBe("fuse");
    }),
  { tags: unitTags },
);

it.live(
  "mount manager refcounts concurrent mounts, cleans up on final scope close, and detects conflicts",
  () =>
    Effect.gen(function* () {
      const calls: SpawnedRecord[] = [];
      let mounted = false;
      let rcloneSpawns = 0;
      let activeRcloneExit: Deferred.Deferred<ChildProcessSpawner.ExitCode> | undefined;

      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") {
            return yield* Effect.die("Unexpected PipedCommand");
          }
          const args = command.args.map(String);
          calls.push({ command: command.command, args, env: command.options.env });
          const exitDeferred = yield* Deferred.make<ChildProcessSpawner.ExitCode>();

          if (command.command === "rclone") {
            rcloneSpawns++;
            activeRcloneExit = exitDeferred;
            mounted = true;
            // Shut down cleanly when the mount scope closes.
            yield* Effect.addFinalizer(() =>
              Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(0)).pipe(Effect.ignore),
            );
            return makeFakeHandle({ exitDeferred });
          }

          if (command.command === "fusermount3") {
            mounted = false;
          }
          yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(0));
          return makeFakeHandle({ exitDeferred });
        }),
      );

      const manager = yield* makeRcloneMountManager(Option.none(), {
        isMounted: () => Effect.succeed(mounted),
        readyPollInterval: "2 millis",
        readyMaxAttempts: 50,
        restartBaseDelay: "5 millis",
      });

      const spec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct.r2.cloudflarestorage.com",
          bucketName: "bucket-a",
          region: "auto",
          accessKeyId: "ak",
          secretAccessKey: Redacted.make("sk"),
        },
        path: "/mnt/r2",
        prefix: "proj-1",
      });

      const scope1 = yield* Scope.make();
      const scope2 = yield* Scope.make();

      const p1 = yield* manager
        .mount(Option.some(spawner), spec, "bucket-a")
        .pipe(Scope.provide(scope1));
      const p2 = yield* manager
        .mount(Option.some(spawner), spec, "bucket-a")
        .pipe(Scope.provide(scope2));

      expect(p1).toBe("/mnt/r2");
      expect(p2).toBe("/mnt/r2");
      expect(rcloneSpawns).toBe(1);

      // Conflicting mount options at the same path fail with RcloneMountConflict.
      const conflictingSpec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct.r2.cloudflarestorage.com",
          bucketName: "bucket-a",
          region: "auto",
          accessKeyId: "ak",
          secretAccessKey: Redacted.make("sk"),
        },
        path: "/mnt/r2",
        prefix: "proj-2",
      });
      const conflictScope = yield* Scope.make();
      const conflict = yield* Effect.result(
        manager
          .mount(Option.some(spawner), conflictingSpec, "bucket-a")
          .pipe(Scope.provide(conflictScope)),
      );
      yield* Scope.close(conflictScope, Exit.void);
      expect(Result.isFailure(conflict)).toBe(true);
      if (Result.isFailure(conflict)) {
        expect(conflict.failure._tag).toBe("RcloneMountConflict");
      }

      // Closing the first scope keeps the shared mount alive.
      yield* Scope.close(scope1, Exit.void);
      expect(mounted).toBe(true);
      expect(calls.some((c) => c.command === "fusermount3")).toBe(false);
      expect(yield* Deferred.isDone(activeRcloneExit!)).toBe(false);

      // Closing the second (last) scope tears down rclone and unmounts.
      yield* Scope.close(scope2, Exit.void);
      expect(mounted).toBe(false);
      expect(calls.some((c) => c.command === "fusermount3" && c.args[0] === "-u")).toBe(true);
    }),
  { tags: unitTags },
);

it.live(
  "mount manager fails immediately with stderr when rclone exits before mountpoint appears",
  () =>
    Effect.gen(function* () {
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") {
            return yield* Effect.die("Unexpected PipedCommand");
          }
          const exitDeferred = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
          if (command.command === "rclone") {
            yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(1));
            return makeFakeHandle({
              exitDeferred,
              stderrText: "Fatal error: failed to mount FUSE fs: permission denied",
            });
          }
          yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(0));
          return makeFakeHandle({ exitDeferred });
        }),
      );

      const manager = yield* makeRcloneMountManager(Option.none(), {
        isMounted: () => Effect.succeed(false),
        readyPollInterval: "10 millis",
        readyMaxAttempts: 50,
      });

      const spec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct.r2.cloudflarestorage.com",
          bucketName: "bucket-a",
          region: "auto",
          accessKeyId: "ak",
          secretAccessKey: Redacted.make("sk"),
        },
      });

      const scope = yield* Scope.make();
      const result = yield* Effect.result(
        manager.mount(Option.some(spawner), spec, "bucket-a").pipe(Scope.provide(scope)),
      );
      yield* Scope.close(scope, Exit.void);

      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure._tag).toBe("RcloneMountFailed");
        if (result.failure._tag === "RcloneMountFailed") {
          expect(result.failure.exitCode).toBe(1);
          expect(result.failure.stderr).toContain("permission denied");
        }
      }
    }),
  { tags: unitTags },
);

it.live(
  "mount manager restarts rclone on unexpected post-ready exit until scope closes",
  () =>
    Effect.gen(function* () {
      let rcloneSpawns = 0;
      const firstExit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const secondExit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();

      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") {
            return yield* Effect.die("Unexpected PipedCommand");
          }
          if (command.command === "rclone") {
            rcloneSpawns++;
            const exitDeferred = rcloneSpawns === 1 ? firstExit : secondExit;
            yield* Effect.addFinalizer(() =>
              Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(0)).pipe(Effect.ignore),
            );
            return makeFakeHandle({ exitDeferred });
          }
          const ok = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
          yield* Deferred.succeed(ok, ChildProcessSpawner.ExitCode(0));
          return makeFakeHandle({ exitDeferred: ok });
        }),
      );

      const manager = yield* makeRcloneMountManager(Option.none(), {
        isMounted: () => Effect.succeed(true),
        readyPollInterval: "2 millis",
        readyMaxAttempts: 20,
        restartBaseDelay: "5 millis",
        maxRestarts: 3,
      });

      const spec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct.r2.cloudflarestorage.com",
          bucketName: "bucket-a",
          region: "auto",
          accessKeyId: "ak",
          secretAccessKey: Redacted.make("sk"),
        },
      });

      const scope = yield* Scope.make();
      yield* manager.mount(Option.some(spawner), spec, "bucket-a").pipe(Scope.provide(scope));
      expect(rcloneSpawns).toBe(1);

      // Simulate unexpected daemon crash after mount became ready.
      yield* Deferred.succeed(firstExit, ChildProcessSpawner.ExitCode(137));
      for (let i = 0; i < 40 && rcloneSpawns < 2; i++) {
        yield* Effect.sleep("5 millis");
      }
      expect(rcloneSpawns).toBe(2);

      yield* Scope.close(scope, Exit.void);
    }),
  { tags: unitTags },
);

it.effect(
  "mount manager fails with RcloneMountNotSupported when ChildProcessSpawner is absent",
  () =>
    Effect.gen(function* () {
      const manager = yield* makeRcloneMountManager(Option.none());
      const spec = buildRcloneMountSpec({
        credentials: {
          endpoint: "https://acct.r2.cloudflarestorage.com",
          bucketName: "bucket-a",
          region: "auto",
          accessKeyId: "ak",
          secretAccessKey: Redacted.make("sk"),
        },
      });
      const scope = yield* Scope.make();
      const result = yield* Effect.result(
        manager.mount(Option.none(), spec, "bucket-a").pipe(Scope.provide(scope)),
      );
      yield* Scope.close(scope, Exit.void);

      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure._tag).toBe("RcloneMountNotSupported");
      }
    }),
  { tags: unitTags },
);

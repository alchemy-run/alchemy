import * as Binding from "alchemy/Binding";
import type { MountBinding, MountCapability } from "alchemy/Mount";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import type * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type { Bucket } from "./Bucket.ts";
import {
  buildRcloneMountSpec,
  DEFAULT_MOUNT_PATH,
  makeRcloneMountManager,
  normalizePrefix,
  type RcloneMountError,
  type RcloneMountMode,
  type RcloneVfsCacheMode,
} from "./internal/RcloneMount.ts";
import {
  TempCredentials,
  type TempCredentialsError,
  type TempCredentialsValue,
} from "./TempCredentials.ts";
import { TempCredentialsHttp } from "./TempCredentialsHttp.ts";

export { DEFAULT_MOUNT_PATH };

/** Access mode for a mounted R2 bucket or prefix. */
export type BucketMountMode = RcloneMountMode;

/** Options for {@link MountBucket}. */
export interface BucketMountOptions {
  /**
   * Directory path inside the host or sandbox where the bucket or prefix is mounted.
   * @default "/mnt/r2"
   */
  readonly path?: string;
  /**
   * Optional object key prefix to mount and scope temporary credentials to
   * (for example `"projects/acme/"`).
   */
  readonly prefix?: string;
  /**
   * Whether the mount is read-only or allows writes.
   * @default "read-only"
   */
  readonly mode?: BucketMountMode;
  /**
   * Lifetime in seconds for minted temporary credentials (`1` to `604800`).
   * @default 3600
   */
  readonly ttlSeconds?: number;
  /**
   * rclone VFS caching mode (`"full"` enables chunked range reads and local
   * disk caching for random-seek workloads such as large PDFs).
   * @default "full"
   */
  readonly cacheMode?: RcloneVfsCacheMode;
  /**
   * Maximum local disk space used by rclone's VFS cache.
   * @default "512M"
   */
  readonly cacheMaxSize?: string;
  /**
   * Initial byte range chunk size fetched per VFS read.
   * @default "4M"
   */
  readonly readChunkSize?: string;
  /**
   * Upper limit for VFS read chunk growth.
   * @default "64M"
   */
  readonly readChunkSizeLimit?: string;
  /**
   * Directory listing cache TTL.
   * @default "30s"
   */
  readonly dirCacheTime?: string;
  /** Optional directory for rclone's VFS cache files. */
  readonly cacheDir?: string;
}

/** Pre-minted S3 / R2 credentials accepted by {@link MountAnyBucketClient.mount}. */
export interface MountBucketCredentials extends Pick<
  TempCredentialsValue,
  "endpoint" | "bucketName" | "region" | "accessKeyId"
> {
  /** Secret access key (or temporary secret access key). */
  readonly secretAccessKey: Redacted.Redacted<string> | string;
  /** Optional STS session token from {@link TempCredentials}. */
  readonly sessionToken?: Redacted.Redacted<string> | string;
}

/** Options for mounting an arbitrary R2 bucket at runtime via {@link MountBucket}(). */
export interface MountAnyBucketOptions extends BucketMountOptions {
  /** S3 endpoint, bucket name, and credentials (typically from {@link TempCredentials}). */
  readonly credentials: MountBucketCredentials;
}

/** `rclone mount` exited or timed out before the mountpoint became ready. */
export class MountFailed extends Data.TaggedError("Cloudflare.R2.MountFailed")<{
  readonly bucket: string;
  readonly path: string;
  readonly exitCode: number;
  readonly stderr: string;
}> {
  override get message() {
    return `rclone mount ${this.bucket} at ${this.path} exited ${this.exitCode}: ${this.stderr.trim()}`;
  }
}

/** The host cannot spawn FUSE processes (for example, a Cloudflare Worker). */
export class MountNotSupported extends Data.TaggedError("Cloudflare.R2.MountNotSupported")<{
  readonly message: string;
}> {}

/** The target path is already mounted in this process with different options. */
export class MountConflict extends Data.TaggedError("Cloudflare.R2.MountConflict")<{
  readonly path: string;
  readonly message: string;
}> {}

/** Errors returned when mounting an R2 bucket with {@link MountBucket}. */
export type MountError = MountFailed | MountNotSupported | MountConflict;

/**
 * Mount handle returned by `Cloudflare.R2.MountBucket(bucket, options)`.
 */
export interface BucketMountRef {
  /** Bound R2 bucket resource. */
  readonly bucket: Bucket;
  /** Mount directory path on the host. */
  readonly path: string;
  /** Normalized key prefix mounted at `path`, if scoped to a prefix. */
  readonly prefix: string | undefined;
  /** Configured access mode (`"read-only"` or `"read-write"`). */
  readonly mode: BucketMountMode;
  /**
   * Mint scoped temporary R2 credentials and mount the bucket (or prefix) at
   * `path` for the life of the current scope, returning `path`.
   *
   * Concurrent scopes mounting the same path with identical options share one
   * `rclone` FUSE process; closing the last scope flushes and unmounts.
   */
  mount(): Effect.Effect<string, MountError | TempCredentialsError, RuntimeContext | Scope.Scope>;
}

/**
 * Runtime mount client returned by `Cloudflare.R2.MountBucket()`, useful when
 * credentials arrive dynamically (for example from a `SandboxGateway` running
 * {@link TempCredentials}).
 */
export interface MountAnyBucketClient {
  /**
   * Mount the bucket described by `options.credentials` at `options.path` for
   * the life of the current scope and return the mounted path.
   */
  mount(
    options: MountAnyBucketOptions,
  ): Effect.Effect<string, MountError, RuntimeContext | Scope.Scope>;
}

/**
 * The R2 FUSE mount capability (`rclone` + `fuse3`) installed into a host's
 * image (`Daytona.Sandbox`, `Cloudflare.Container`, `AWS.ECS.Task`, etc.).
 *
 * Ephemeral `Daytona.Image` definitions can also include
 * `Cloudflare.R2.r2MountCapability.install` directly in their Dockerfile.
 */
export const r2MountCapability: MountCapability = {
  id: "cloudflare-r2",
  install: [
    "RUN (command -v apt-get >/dev/null && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl fuse3 rclone && rm -rf /var/lib/apt/lists/*) || (command -v apk >/dev/null && apk add --no-cache ca-certificates curl fuse3 rclone)",
  ],
  requires: { fuse: true },
};

type BindableHost = {
  readonly Type: string;
  readonly LogicalId: string;
  bind: (sid: string, data: MountBinding) => Effect.Effect<void>;
};

const bindMountCapability = Effect.gen(function* () {
  if (globalThis.__ALCHEMY_RUNTIME__) return;
  const host = (yield* Binding.Host) as BindableHost | undefined;
  if (!host) return;
  // `Binding.Host` is typed as a bare `ResourceLike` (no `bind`); every
  // mount-capable host accepts `MountBinding` (`mounts: MountCapability[]`).
  yield* host.bind("Cloudflare.R2.MountBucket", { mounts: [r2MountCapability] });
});

const mapRcloneError = (error: RcloneMountError): MountError => {
  switch (error._tag) {
    case "RcloneMountFailed":
      return new MountFailed({
        bucket: error.bucket,
        path: error.path,
        exitCode: error.exitCode,
        stderr: error.stderr,
      });
    case "RcloneMountNotSupported":
      return new MountNotSupported({ message: error.message });
    case "RcloneMountConflict":
      return new MountConflict({ path: error.path, message: error.message });
  }
};

/**
 * Mount a Cloudflare R2 {@link Bucket} (or a prefix within it) as a local POSIX
 * directory inside a FUSE-capable host (`Daytona.Sandbox`, `Cloudflare.Container`,
 * `AWS.ECS.Task`, etc.) using `rclone` + `fuse3`.
 *
 * At deploy time, the binding attaches {@link r2MountCapability} so the host
 * installs `rclone` and `fuse3` into its image (for example via a derived
 * Daytona image) and validates `MOUNT_SUPPORT.fuse` at plan time. At
 * runtime, calling `mount()` mints short-lived, prefix-scoped temporary S3
 * credentials through {@link TempCredentials} and supervises a read-only (by
 * default) VFS-cached FUSE mount for the life of the scope.
 *
 * Because `MountBucket` configures the host itself (`{ local: true }`), calling
 * `MountBucket(bucket)` inside a `Daytona.Sandbox` (which enables sandbox
 * protection by default) requires either `Gateway.Unprotected` on an own-code
 * sandbox or splitting credential minting across a `SandboxGateway` using
 * `TempCredentials(bucket)` on the gateway + `MountBucket()` in the sandbox.
 *
 * ### Mounting a Bucket Prefix in a Daytona Sandbox
 * **Example:** Mount a read-only project prefix at `/mnt/r2`
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Daytona from "@alchemy.run/daytona";
 * import * as Gateway from "alchemy/Gateway";
 * import * as Effect from "effect/Effect";
 * import * as FileSystem from "effect/FileSystem";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Layer from "effect/Layer";
 *
 * const Assets = Cloudflare.R2.Bucket("Assets");
 * const Base = Daytona.Image("Base", { image: "node:22-bookworm-slim" });
 *
 * export default class Agent extends Daytona.Sandbox<Agent>()(
 *   "Agent",
 *   { image: Base, main: import.meta.url, public: true },
 *   Effect.gen(function* () {
 *     const mounted = yield* Cloudflare.R2.MountBucket(Assets, {
 *       path: "/mnt/r2",
 *       prefix: "projects/acme/",
 *       mode: "read-only",
 *     });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       fetch: Effect.scoped(
 *         Effect.gen(function* () {
 *           const dir = yield* mounted.mount();
 *           const files = yield* fs.readDirectory(dir);
 *           return yield* HttpServerResponse.json({ dir, files });
 *         }),
 *       ).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.R2.MountBucketLive, Gateway.Unprotected))),
 * ) {}
 * ```
 *
 * ### Mounting with Credentials from a Gateway
 * **Example:** Keep the parent API token on a gateway and pass temporary credentials into the sandbox
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 *
 * const Assets = Cloudflare.R2.Bucket("Assets");
 *
 * const program = Effect.gen(function* () {
 *   const tempCreds = yield* Cloudflare.R2.TempCredentials(Assets);
 *   const r2Mount = yield* Cloudflare.R2.MountBucket();
 *   return Effect.scoped(
 *     Effect.gen(function* () {
 *       const credentials = yield* tempCreds.create({ prefixes: ["projects/acme/"] });
 *       return yield* r2Mount.mount({ credentials, path: "/mnt/r2", prefix: "projects/acme/" });
 *     }),
 *   );
 * }).pipe(Effect.provide(Cloudflare.R2.MountBucketLive));
 * ```
 *
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface MountBucket extends Binding.Service<
  MountBucket,
  "Cloudflare.R2.MountBucket",
  {
    (bucket: Bucket, options?: BucketMountOptions): Effect.Effect<BucketMountRef>;
    (bucket?: undefined): Effect.Effect<MountAnyBucketClient>;
  } & ((
    bucket?: Bucket,
    options?: BucketMountOptions,
  ) => Effect.Effect<BucketMountRef & MountAnyBucketClient>)
> {}

export const MountBucket = Binding.Service<MountBucket>("Cloudflare.R2.MountBucket", {
  local: true,
});

/**
 * Live implementation of {@link MountBucket} backed by `rclone mount`,
 * `fuse3`, and {@link TempCredentialsHttp}.
 *
 * @layer
 * @provides Cloudflare.R2.MountBucket
 * @product R2
 * @category Storage & Databases
 */
export const MountBucketLive = Layer.effect(
  MountBucket,
  Effect.gen(function* () {
    const createTempCredentials = yield* TempCredentials;
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner);
    const fsOption = yield* Effect.serviceOption(FileSystem.FileSystem);
    const manager = yield* makeRcloneMountManager(fsOption);

    return Effect.fn("Cloudflare.R2.MountBucket")(function* (
      bucket?: Bucket,
      options?: BucketMountOptions,
    ) {
      yield* bindMountCapability;

      if (bucket === undefined) {
        const client: MountAnyBucketClient = {
          mount: (input) => {
            const spec = buildRcloneMountSpec({
              credentials: input.credentials,
              path: input.path,
              prefix: input.prefix,
              mode: input.mode,
              cacheMode: input.cacheMode,
              cacheMaxSize: input.cacheMaxSize,
              readChunkSize: input.readChunkSize,
              readChunkSizeLimit: input.readChunkSizeLimit,
              dirCacheTime: input.dirCacheTime,
              cacheDir: input.cacheDir,
            });
            return manager
              .mount(spawner, spec, input.credentials.bucketName)
              .pipe(Effect.mapError(mapRcloneError));
          },
        };
        return client as BucketMountRef & MountAnyBucketClient;
      }

      const mode: BucketMountMode = options?.mode ?? "read-only";
      const prefix = normalizePrefix(options?.prefix);
      const path = options?.path ?? DEFAULT_MOUNT_PATH;
      const tempCreds = yield* createTempCredentials(bucket, {
        access: mode === "read-write" ? "read-write" : "read",
      });
      const apiPrefix = prefix ? `${prefix}/` : undefined;

      const ref: BucketMountRef = {
        bucket,
        path,
        prefix,
        mode,
        mount: () =>
          Effect.gen(function* () {
            const credentials = yield* tempCreds.create({
              prefixes: apiPrefix ? [apiPrefix] : undefined,
              permission: mode === "read-write" ? "object-read-write" : "object-read-only",
              ttlSeconds: options?.ttlSeconds,
            });
            const spec = buildRcloneMountSpec({
              credentials,
              path,
              prefix,
              mode,
              cacheMode: options?.cacheMode,
              cacheMaxSize: options?.cacheMaxSize,
              readChunkSize: options?.readChunkSize,
              readChunkSizeLimit: options?.readChunkSizeLimit,
              dirCacheTime: options?.dirCacheTime,
              cacheDir: options?.cacheDir,
            });
            return yield* manager
              .mount(spawner, spec, credentials.bucketName)
              .pipe(Effect.mapError(mapRcloneError));
          }),
      };

      return ref as BucketMountRef & MountAnyBucketClient;
    });
  }),
).pipe(Layer.provide(TempCredentialsHttp));

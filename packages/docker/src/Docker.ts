import { createPhysicalName } from "alchemy/PhysicalName";
import type { ScopedPlanStatusSession } from "alchemy/Report";
import { reveal } from "alchemy/Util/Redaction";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { PlatformError, SystemError, type SystemErrorTag } from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { classifyDockerRegistryError, type DockerImagePublicationError } from "./RegistryError.ts";

/** Credentials for a single image registry, scoped to a Docker command. */
export interface RegistryCredentials {
  /** Registry hostname, without a URL scheme. */
  server: string;
  /** Registry authentication username. */
  username: string;
  /** Registry password or access token. Use `Redacted.make(...)` or `Config.Redacted(...)`. */
  password: Redacted.Redacted<string>;
}

const RegistryAuth = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) => {
      const decoded = Base64.decode(value);
      return Result.isSuccess(decoded) && decoded.success.indexOf(58) > 0;
    }),
  ),
);

const decodeRegistryAuthConfig = Schema.Struct({
  auths: Schema.Record(Schema.String, Schema.Struct({ auth: RegistryAuth })).pipe(
    Schema.NullOr,
    Schema.optional,
  ),
}).pipe(Schema.fromJsonString, (schema) =>
  Schema.decodeEffect(schema, { onExcessProperty: "error" }),
);

// CLI output is untrusted JSON. Decoding through Schema keeps malformed
// responses in Effect's typed error channel rather than throwing in map.
const decodeInspectResult = Schema.NonEmptyArray(Schema.Unknown).pipe(
  Schema.fromJsonString,
  Schema.decodeEffect,
);

// Docker inspect output is open: keep fields this version doesn't know at
// every object boundary so a decoded container can be passed through whole.
const openStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Unknown)]);

const mutableArray = <S extends Schema.Constraint>(schema: S) =>
  Schema.Array(schema).pipe(Schema.mutable);

const StringMap = Schema.Record(Schema.String, Schema.String);
const NullableStringMap = StringMap.pipe(Schema.NullOr);
const OptionalNullableStringMap = NullableStringMap.pipe(Schema.optionalKey);
const NullableStringArray = Schema.String.pipe(mutableArray, Schema.NullOr);
const OptionalNullableStringArray = NullableStringArray.pipe(Schema.optionalKey);

const PortBinding = openStruct({
  HostIp: Schema.String,
  HostPort: Schema.String,
});
const NullablePortBinding = PortBinding.pipe(mutableArray, Schema.NullOr);
const PortBindings = Schema.Record(Schema.String, NullablePortBinding).pipe(Schema.NullOr);

const NetworkInspect = openStruct({
  NetworkID: Schema.String,
  Aliases: NullableStringArray,
  IPAMConfig: openStruct({
    IPv4Address: Schema.optionalKey(Schema.String),
    IPv6Address: Schema.optionalKey(Schema.String),
  }).pipe(Schema.NullOr, Schema.optionalKey),
  IPAddress: Schema.optionalKey(Schema.String),
  GlobalIPv6Address: Schema.optionalKey(Schema.String),
  GwPriority: Schema.optionalKey(Schema.Number),
  DriverOpts: OptionalNullableStringMap,
});

const ContainerInspect = openStruct({
  Id: Schema.String,
  Image: Schema.String,
  Name: Schema.optionalKey(Schema.String),
  State: openStruct({
    Status: Schema.Literals([
      "created",
      "running",
      "paused",
      "restarting",
      "removing",
      "exited",
      "dead",
    ]),
    Health: openStruct({
      Status: Schema.Literals(["starting", "healthy", "unhealthy"]),
    }).pipe(Schema.optionalKey),
  }),
  Created: Schema.String,
  Config: openStruct({
    Image: Schema.String,
    Cmd: NullableStringArray,
    Env: NullableStringArray,
    Hostname: Schema.optionalKey(Schema.String),
    Entrypoint: OptionalNullableStringArray,
    WorkingDir: Schema.optionalKey(Schema.String),
    Tty: Schema.optionalKey(Schema.Boolean),
    OpenStdin: Schema.optionalKey(Schema.Boolean),
    User: Schema.optionalKey(Schema.String),
    StopSignal: Schema.optionalKey(Schema.String),
    Labels: NullableStringMap,
    StopTimeout: Schema.optionalKey(Schema.Number),
    Healthcheck: openStruct({
      Test: OptionalNullableStringArray,
      Interval: Schema.optionalKey(Schema.Number),
      Timeout: Schema.optionalKey(Schema.Number),
      Retries: Schema.optionalKey(Schema.Number),
      StartPeriod: Schema.optionalKey(Schema.Number),
      StartInterval: Schema.optionalKey(Schema.Number),
    }).pipe(Schema.NullOr, Schema.optionalKey),
  }),
  HostConfig: openStruct({
    PortBindings,
    Binds: NullableStringArray,
    ExtraHosts: NullableStringArray,
    Dns: OptionalNullableStringArray,
    DnsSearch: OptionalNullableStringArray,
    DnsOptions: OptionalNullableStringArray,
    RestartPolicy: openStruct({
      Name: Schema.String,
      MaximumRetryCount: Schema.Number,
    }),
    AutoRemove: Schema.Boolean,
    NetworkMode: Schema.optionalKey(Schema.String),
    CapAdd: OptionalNullableStringArray,
    CapDrop: OptionalNullableStringArray,
    Memory: Schema.optionalKey(Schema.Number),
    ShmSize: Schema.optionalKey(Schema.Number),
    IpcMode: Schema.optionalKey(Schema.String),
    PidMode: Schema.optionalKey(Schema.String),
    Sysctls: OptionalNullableStringMap,
    Privileged: Schema.optionalKey(Schema.Boolean),
    DeviceRequests: openStruct({
      Driver: Schema.optionalKey(Schema.String),
      Count: Schema.optionalKey(Schema.Number),
      DeviceIDs: OptionalNullableStringArray,
      Capabilities: Schema.String.pipe(
        mutableArray,
        mutableArray,
        Schema.NullOr,
        Schema.optionalKey,
      ),
      Options: OptionalNullableStringMap,
    }).pipe(mutableArray, Schema.NullOr, Schema.optionalKey),
    MemorySwap: Schema.optionalKey(Schema.Number),
    MemoryReservation: Schema.optionalKey(Schema.Number),
    NanoCpus: Schema.optionalKey(Schema.Number),
    CpusetCpus: Schema.optionalKey(Schema.String),
    CpusetMems: Schema.optionalKey(Schema.String),
    PidsLimit: Schema.Number.pipe(Schema.NullOr, Schema.optionalKey),
    ReadonlyRootfs: Schema.optionalKey(Schema.Boolean),
    SecurityOpt: OptionalNullableStringArray,
    UsernsMode: Schema.optionalKey(Schema.String),
    GroupAdd: OptionalNullableStringArray,
    Ulimits: openStruct({
      Name: Schema.String,
      Soft: Schema.Number,
      Hard: Schema.Number,
    }).pipe(mutableArray, Schema.NullOr, Schema.optionalKey),
    LogConfig: openStruct({
      Type: Schema.String,
      Config: NullableStringMap,
    }).pipe(Schema.optionalKey),
    OomScoreAdj: Schema.optionalKey(Schema.Number),
    Init: Schema.Boolean.pipe(Schema.NullOr, Schema.optionalKey),
    Tmpfs: OptionalNullableStringMap,
    Devices: openStruct({
      PathOnHost: Schema.String,
      PathInContainer: Schema.String,
      CgroupPermissions: Schema.String,
    }).pipe(mutableArray, Schema.NullOr, Schema.optionalKey),
  }),
  AppArmorProfile: Schema.optionalKey(Schema.String),
  NetworkSettings: openStruct({
    Networks: Schema.Record(Schema.String, NetworkInspect).pipe(Schema.NullOr),
    Ports: Schema.optionalKey(PortBindings),
  }),
});

const decodeContainerInspect = Schema.NonEmptyArray(ContainerInspect).pipe(
  Schema.fromJsonString,
  Schema.decodeEffect,
);

const decodeSwarmInfo = Schema.Struct({
  NodeID: Schema.String,
  LocalNodeState: Schema.String,
  ControlAvailable: Schema.Boolean,
  Cluster: Schema.NullOr(
    Schema.Struct({ ID: Schema.String, CreatedAt: Schema.optional(Schema.String) }),
  ).pipe(Schema.optional),
  RemoteManagers: Schema.Array(Schema.Struct({ NodeID: Schema.String, Addr: Schema.String })).pipe(
    Schema.NullOr,
    Schema.optional,
  ),
  Managers: Schema.optional(Schema.Number),
  Nodes: Schema.optional(Schema.Number),
}).pipe(Schema.fromJsonString, Schema.decodeEffect);

const DockerEndpointSpec = Schema.Struct({
  host: Schema.NonEmptyString,
  ca: Schema.optional(Schema.String),
  cert: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  "skip-tls-verify": Schema.optional(
    Schema.String.check(Schema.isPattern(/^(?:true|t|1|false|f|0)$/i)),
  ),
});

export class Docker extends Context.Service<
  Docker,
  {
    /** Runs a Docker command and returns the output. Use this to run a command that doesn't have a dedicated method. */
    readonly run: (args: Array<string>) => Effect.Effect<CommandOutput, PlatformError>;
    /** Writes build files and an inline Dockerfile to the given context directory. */
    readonly materialize: (options: {
      context: string;
      dockerfile: string;
      files: ReadonlyArray<{ path: string; content: string | Uint8Array }>;
    }) => Effect.Effect<void, PlatformError>;
    readonly container: {
      /** Creates a new container. */
      readonly create: (options: {
        name: string;
        image: string;
        volume: Array<string> | undefined;
        /** Typed mounts serialized as repeated Docker `--mount` CSV arguments. */
        mount?: Array<string> | undefined;
        env: Record<string, string> | undefined;
        /** Overrides the image's ENTRYPOINT executable. */
        entrypoint?: string | undefined;
        /** Working directory for the container process. */
        workdir?: string | undefined;
        /** Image platform, e.g. `linux/amd64`. */
        platform?: string | undefined;
        /** Paths to Docker env files, forwarded as repeated `--env-file`. */
        "env-file"?: Array<string> | undefined;
        restart: "no" | "always" | "on-failure" | "unless-stopped";
        rm: boolean;
        "health-cmd": string | undefined;
        /** `--no-healthcheck`: disable any healthcheck defined by the image. */
        "no-healthcheck"?: boolean;
        "health-interval": string | undefined;
        "health-timeout": string | undefined;
        "health-retries": number | undefined;
        "health-start-period": string | undefined;
        "health-start-interval": string | undefined;
        "stop-timeout": string | undefined;
        p: Array<string> | undefined;
        /** `--add-host` entries, each `hostname:address`. */
        "add-host"?: Array<string> | undefined;
        /** Container hostname. */
        hostname?: string | undefined;
        /** Explicit DNS servers. */
        dns?: Array<string> | undefined;
        /** DNS search domains. */
        "dns-search"?: Array<string> | undefined;
        /** Resolver options such as `ndots:1`. */
        "dns-option"?: Array<string> | undefined;
        /** Docker network namespace, including `container:<id>`. */
        network?: string | undefined;
        /** IPC namespace mode. */
        ipc?: string | undefined;
        /** PID namespace mode. */
        pid?: string | undefined;
        /** Namespace-scoped sysctls. */
        sysctl?: Record<string, string> | undefined;
        /** Linux capabilities to add. */
        "cap-add"?: Array<string> | undefined;
        /** Linux capabilities to drop. */
        "cap-drop"?: Array<string> | undefined;
        /** Hard memory limit in Docker's byte-suffix format. */
        memory?: string | undefined;
        /** Shared-memory filesystem size (`/dev/shm`). */
        "shm-size"?: string | undefined;
        /** Combined memory-and-swap limit in Docker's byte-suffix format. */
        "memory-swap"?: string | undefined;
        /** Soft memory reservation for memory contention. */
        "memory-reservation"?: string | undefined;
        /** CPU quota, in cores. */
        cpus?: number | undefined;
        /** Linux CPU affinity list. */
        "cpuset-cpus"?: string | undefined;
        /** Linux NUMA memory node affinity list. */
        "cpuset-mems"?: string | undefined;
        /** Per-container process and thread limit. */
        "pids-limit"?: number | undefined;
        /** Mount the root filesystem read-only. */
        "read-only"?: boolean | undefined;
        /** Enable Docker privileged mode. */
        privileged?: boolean | undefined;
        /** Security options such as `no-new-privileges` and seccomp/AppArmor profiles. */
        "security-opt"?: Array<string> | undefined;
        /** Per-container user namespace; "host" disables daemon user remapping. */
        userns?: string | undefined;
        /** Supplemental Linux groups. */
        "group-add"?: Array<string> | undefined;
        /** Per-process soft/hard resource limits. */
        ulimit?: Array<string> | undefined;
        /** Docker log driver. */
        "log-driver"?: string | undefined;
        /** Driver-specific Docker logging options. */
        "log-opt"?: Array<string> | undefined;
        /** Kernel OOM score adjustment. */
        "oom-score-adj"?: number | undefined;
        /** Signal used on container stop. */
        "stop-signal"?: string | undefined;
        /** Run Docker's tiny init process. */
        init?: boolean | undefined;
        /** Runtime UID/GID or named user. */
        user?: string | undefined;
        /** Keep stdin open when detached. */
        interactive?: boolean | undefined;
        /** Allocate a TTY. */
        tty?: boolean | undefined;
        /** GPU device request, e.g. `all`. */
        gpus?: string | undefined;
        /** Docker tmpfs mount expressions (target[:options]). */
        tmpfs?: Array<string> | undefined;
        /** Host devices in Docker's `host:container[:permissions]` form. */
        device?: Array<string> | undefined;
        command: Array<string> | undefined;
        label?: Record<string, string>;
        context?: Docker.Target;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /**
       * Inspects a container. The CLI output is validated against the container
       * shape; malformed output fails with `PlatformError` (`InvalidData`), while
       * a missing container fails with `PlatformError` (`NotFound`).
       */
      readonly inspect: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<Docker.Container, PlatformError>;
      /** Removes a container. */
      readonly remove: (
        name: string,
        force?: boolean,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /** Starts a container. */
      readonly start: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /** Resumes a paused container. */
      readonly unpause: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /** Stops a container. */
      readonly stop: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
    };
    readonly image: {
      /**
       * Builds locally, or publishes to a registry when credentials are
       * supplied. With Buildx 0.26.0 or newer the image is exported straight
       * from BuildKit (`buildx build --push`); older plugins build into the
       * local image store and then `push`. If a session is provided, build
       * logs will be emitted as session notes.
       */
      readonly build: (
        options: {
          context: string;
          /** Image tags to build and publish together. */
          tag: string | [string, ...string[]];
          file?: string;
          platform?: string;
          target?: string;
          "build-arg"?: Record<string, string>;
          /**
           * BuildKit secrets, keyed by id (`RUN --mount=type=secret,id=<id>`).
           * Values reach `docker` through its environment, never its argv,
           * and are not written to the image.
           */
          secrets?: Record<string, string | Redacted.Redacted<string>>;
          "cache-from"?: Array<string>;
          "cache-to"?: Array<string>;
          args?: Array<string>;
          engineContext?: Docker.Target;
          /** Registry auth for the build itself (base images, caches); publishes nothing. */
          credentials?: RegistryCredentials;
          /**
           * Load the built image into the local image store (`buildx build
           * --load`), for a build that publishes nothing but whose image is
           * used afterwards. A builder that runs outside the engine (the
           * `docker-container`, `kubernetes` and `remote` drivers) otherwise
           * keeps the result only in its build cache. Without a Buildx
           * plugin the build always lands in the local store.
           * @default false
           */
          load?: boolean;
        },
        session?: ScopedPlanStatusSession,
        registry?: RegistryCredentials,
      ) => Effect.Effect<CommandOutput, DockerImagePublicationError>;
      /**
       * Pulls an image. With `credentials`, the pull authenticates through an
       * isolated docker config instead of the ambient `docker login`.
       */
      readonly pull: (
        ref: string,
        platform?: string,
        context?: Docker.Target,
        session?: Pick<ScopedPlanStatusSession, "note">,
        credentials?: RegistryCredentials,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /**
       * Pushes an image to a registry. When `platform` is given, only that
       * platform's manifest is pushed (`docker push --platform`) — with the
       * containerd image store, a bare push sends every locally-present
       * variant of a multi-arch tag, so a stale other-arch variant in the
       * local cache would otherwise reach the registry. Engines whose store
       * doesn't support the flag fall back to a plain push (their local tag
       * is already narrowed by `pull --platform`).
       */
      readonly push: (
        ref: string,
        credentials: RegistryCredentials,
        platform?: string,
        context?: Docker.Target,
        session?: Pick<ScopedPlanStatusSession, "note">,
      ) => Effect.Effect<CommandOutput, DockerImagePublicationError>;
      /** Tags an image. */
      readonly tag: (
        source: string,
        target: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /** Inspects an image. */
      readonly inspect: (
        ref: string,
        context?: Docker.Target,
      ) => Effect.Effect<Docker.Image, PlatformError>;
      /** Removes an image. */
      readonly remove: (
        ref: string | Array<string>,
        force?: boolean,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
    };
    readonly volume: {
      /** Creates a new volume. */
      readonly create: (options: {
        name: string;
        driver?: string;
        opt?: Record<string, string>;
        label?: Record<string, string>;
        context?: Docker.Target;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Removes a volume. */
      readonly remove: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /** Inspects a volume. */
      readonly inspect: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<Docker.Volume, PlatformError>;
    };
    readonly context: {
      /** Creates a new Docker context. */
      readonly create: (options: {
        name: string;
        description?: string;
        /** Raw value for `--docker`, for example `host=ssh://user@host`. */
        docker?: string;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Updates an existing Docker context. */
      readonly update: (options: {
        name: string;
        description?: string;
        /** Raw value for `--docker`, for example `host=ssh://user@host`. */
        docker?: string;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Inspects a Docker context. */
      readonly inspect: (name: string) => Effect.Effect<Docker.Context, PlatformError>;
      /** Removes a Docker context. */
      readonly remove: (
        name: string,
        force?: boolean,
      ) => Effect.Effect<CommandOutput, PlatformError>;
    };
    readonly network: {
      /** Creates a new network. */
      readonly create: (options: {
        name: string;
        driver: string;
        /** Whether the network is isolated from external connectivity. */
        internal?: boolean;
        /** Whether standalone containers may attach to the network. */
        attachable?: boolean;
        /** Explicitly enable or disable IPv4 address allocation. */
        ipv4?: boolean;
        ipv6?: boolean;
        /** Network driver options, passed as repeated `--opt` arguments. */
        opt?: Record<string, string>;
        /** Network IP Address Management settings. */
        ipam?: {
          driver?: string;
          options?: Record<string, string>;
          config?: Array<{
            subnet: string;
            gateway?: string;
            ipRange?: string;
            auxAddresses?: Record<string, string>;
          }>;
        };
        label?: Record<string, string>;
        context?: Docker.Target;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Connects a container to a network. */
      readonly connect: (options: {
        network: string;
        container: string;
        alias?: string[];
        ip?: string;
        ip6?: string;
        "gw-priority"?: number;
        /** Driver options for the endpoint, not for the network resource. */
        "driver-opt"?: Record<string, string>;
        context?: Docker.Target;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Disconnects a container from a network. */
      readonly disconnect: (options: {
        network: string;
        container: string;
        context?: Docker.Target;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Inspects a network. */
      readonly inspect: (
        name: string,
        context?: Docker.Target,
      ) => Effect.Effect<Docker.Network, PlatformError>;
      /** Removes a network. */
      readonly remove: (
        id: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
    };
    readonly swarm: {
      /** Initializes swarm mode on the engine (`docker swarm init`). */
      readonly init: (options: {
        context?: Docker.Target;
        "advertise-addr"?: string;
        "listen-addr"?: string;
        "default-addr-pool"?: string[];
        "default-addr-pool-mask-length"?: number;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Reads the engine's swarm state (`docker info --format '{{json .Swarm}}'`). */
      readonly info: (context?: Docker.Target) => Effect.Effect<Docker.SwarmInfo, PlatformError>;
      /** Leaves the swarm (`docker swarm leave`). */
      readonly leave: (
        force?: boolean,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
    };
    readonly service: {
      /** Creates a new service. */
      readonly create: (options: {
        name: string;
        image: string;
        context?: Docker.Target;
        replicas?: number;
        "endpoint-mode"?: "vip" | "dnsrr";
        network?: string[];
        constraint?: string[];
        "replicas-max-per-node"?: number;
        "placement-pref"?: string[];
        "update-parallelism"?: number;
        "update-delay"?: string;
        "update-monitor"?: string;
        "update-failure-action"?: "pause" | "continue" | "rollback";
        "update-max-failure-ratio"?: number;
        "update-order"?: "stop-first" | "start-first";
        "rollback-parallelism"?: number;
        "rollback-delay"?: string;
        "rollback-monitor"?: string;
        "rollback-failure-action"?: "pause" | "continue" | "rollback";
        "rollback-max-failure-ratio"?: number;
        "rollback-order"?: "stop-first" | "start-first";
        "restart-condition"?: "none" | "on-failure" | "any";
        "restart-delay"?: string;
        "restart-max-attempts"?: number;
        "restart-window"?: string;
        "health-cmd"?: string;
        /** `--no-healthcheck`: disable any healthcheck defined by the image. */
        "no-healthcheck"?: boolean;
        "health-interval"?: string;
        "health-timeout"?: string;
        "health-retries"?: number;
        "health-start-period"?: string;
        "stop-grace-period"?: string;
        mount?: string[];
        secret?: string[];
        config?: string[];
        "read-only"?: boolean;
        publish?: string[];
        label?: Record<string, string>;
        env?: Record<string, string>;
        command?: string[];
        args?: string[];
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /** Updates an existing service. */
      readonly update: (options: {
        id: string;
        image: string;
        context?: Docker.Target;
        /** `--force`: replace every task, even when the spec is unchanged. */
        force?: boolean;
        replicas?: number;
        "endpoint-mode"?: "vip" | "dnsrr";
        /** Networks to detach, by name or id; applied before `network-add`. */
        "network-rm"?: string[];
        "network-add"?: string[];
        "constraint-add"?: string[];
        "constraint-rm"?: string[];
        "replicas-max-per-node"?: number;
        "update-parallelism"?: number;
        "update-delay"?: string;
        "update-monitor"?: string;
        "update-failure-action"?: "pause" | "continue" | "rollback";
        "update-max-failure-ratio"?: number;
        "update-order"?: "stop-first" | "start-first";
        "rollback-parallelism"?: number;
        "rollback-delay"?: string;
        "rollback-monitor"?: string;
        "rollback-failure-action"?: "pause" | "continue" | "rollback";
        "rollback-max-failure-ratio"?: number;
        "rollback-order"?: "stop-first" | "start-first";
        "restart-condition"?: "none" | "on-failure" | "any";
        "restart-delay"?: string;
        "restart-max-attempts"?: number;
        "restart-window"?: string;
        "health-cmd"?: string;
        /** `--no-healthcheck`: disable any healthcheck defined by the image. */
        "no-healthcheck"?: boolean;
        "health-interval"?: string;
        "health-timeout"?: string;
        "health-retries"?: number;
        "health-start-period"?: string;
        "stop-grace-period"?: string;
        "mount-add"?: string[];
        /** Mount targets to remove. */
        "mount-rm"?: string[];
        "secret-add"?: string[];
        /** Secret names to remove; applied before `secret-add`. */
        "secret-rm"?: string[];
        "config-add"?: string[];
        /** Config names to remove; applied before `config-add`. */
        "config-rm"?: string[];
        "read-only"?: boolean;
        "publish-add"?: string[];
        /** Published ports to remove, as `target=<port>,protocol=<p>,mode=<m>`. */
        "publish-rm"?: string[];
        "label-add"?: Record<string, string>;
        "label-rm"?: string[];
        "env-add"?: Record<string, string>;
        /** Environment variable names to remove. */
        "env-rm"?: string[];
        args?: string;
      }) => Effect.Effect<CommandOutput, PlatformError>;
      /**
       * Runs `docker service inspect` and returns the raw CLI result.
       *
       * `stdout` is a JSON array of service descriptions, not an already
       * decoded service object. Parse it with `Schema.fromJsonString` and
       * `Schema.decodeEffect` when consuming the Docker service metadata.
       * `stderr` and `exitCode` follow the same `CommandOutput` contract as
       * other low-level CLI methods. Docker command failures use the typed
       * `PlatformError` channel.
       */
      readonly inspect: (
        id: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
      /** Removes a service. */
      readonly remove: (
        id: string,
        context?: Docker.Target,
      ) => Effect.Effect<CommandOutput, PlatformError>;
    };
  }
>()("@alchemy/Docker") {}

export declare namespace Docker {
  /**
   * A Docker engine connection which does not depend on local context metadata.
   * TLS fields are file paths, never private-key or certificate contents.
   */
  export interface EndpointTarget {
    /** Engine URL, such as `ssh://user@host` or `tcp://host:2376`. */
    host: string;
    /** Path to the certificate authority PEM file. */
    ca?: string;
    /** Path to the client certificate PEM file. */
    cert?: string;
    /** Path to the client private key PEM file; not the key contents. */
    key?: string;
    /** Disable server certificate verification when explicitly requested. */
    skipTlsVerify?: boolean;
  }

  /** CLI context name, or a portable engine endpoint. */
  export type Target = string | EndpointTarget;

  export type ContextRef =
    | string
    | {
        name: string;
        /** Persisted endpoint spec of a managed Docker.Context, when available. */
        dockerSpec?: string;
        /** Older Alchemy state recorded the result of `docker context inspect`. */
        docker?: { Host: string; SkipTLSVerify?: boolean } | string;
        /** Lookups must honor their named Docker CLI context and its local config. */
        lookupOnly?: true;
      };

  /**
   * A reference to the Docker engine an operation runs against: a context
   * name, a `Docker.Context` resource, or a `Docker.Swarm` resource
   * (narrowed structurally by its `nodeId` attribute) — passing the swarm
   * also orders the operation after the swarm is initialized.
   */
  export type EngineRef = ContextRef | { nodeId: string; context?: Target };

  export interface SwarmInfo {
    NodeID: string;
    LocalNodeState: "inactive" | "pending" | "active" | "error" | "locked" | (string & {});
    ControlAvailable: boolean;
    Cluster?: { ID: string; CreatedAt?: string } | null;
    RemoteManagers?: ReadonlyArray<{ NodeID: string; Addr: string }> | null;
    Managers?: number;
    Nodes?: number;
  }

  export type ContainerStatus =
    | "created"
    | "running"
    | "paused"
    | "restarting"
    | "removing"
    | "exited"
    | "dead";

  export interface Container {
    Id: string;
    Image: string;
    Name?: string;
    State: {
      Status: ContainerStatus;
      /** Present when the container has a healthcheck. */
      Health?: { Status: "starting" | "healthy" | "unhealthy" };
    };
    Created: string;
    Config: {
      Image: string;
      Cmd: string[] | null;
      Env: string[] | null;
      Hostname?: string;
      Entrypoint?: string[] | null;
      WorkingDir?: string;
      Tty?: boolean;
      OpenStdin?: boolean;
      User?: string;
      StopSignal?: string;
      Labels: Record<string, string> | null;
      StopTimeout?: number;
      Healthcheck?: {
        Test?: string[] | null;
        Interval?: number;
        Timeout?: number;
        Retries?: number;
        StartPeriod?: number;
        StartInterval?: number;
      } | null;
    };
    HostConfig: {
      PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }> | null> | null;
      Binds: string[] | null;
      ExtraHosts: string[] | null;
      Dns?: string[] | null;
      DnsSearch?: string[] | null;
      DnsOptions?: string[] | null;
      RestartPolicy: { Name: string; MaximumRetryCount: number };
      AutoRemove: boolean;
      NetworkMode?: string;
      CapAdd?: string[] | null;
      CapDrop?: string[] | null;
      Memory?: number;
      ShmSize?: number;
      IpcMode?: string;
      PidMode?: string;
      Sysctls?: Record<string, string> | null;
      Privileged?: boolean;
      DeviceRequests?: Array<{
        Driver?: string;
        Count?: number;
        DeviceIDs?: string[] | null;
        Capabilities?: string[][] | null;
        Options?: Record<string, string> | null;
      }> | null;
      MemorySwap?: number;
      MemoryReservation?: number;
      NanoCpus?: number;
      CpusetCpus?: string;
      CpusetMems?: string;
      PidsLimit?: number | null;
      ReadonlyRootfs?: boolean;
      SecurityOpt?: string[] | null;
      UsernsMode?: string;
      GroupAdd?: string[] | null;
      Ulimits?: Array<{ Name: string; Soft: number; Hard: number }> | null;
      LogConfig?: { Type: string; Config: Record<string, string> | null };
      OomScoreAdj?: number;
      Init?: boolean | null;
      Tmpfs?: Record<string, string> | null;
      Devices?: Array<{
        PathOnHost: string;
        PathInContainer: string;
        CgroupPermissions: string;
      }> | null;
    };
    AppArmorProfile?: string;
    NetworkSettings: {
      Networks: Record<
        string,
        {
          NetworkID: string;
          Aliases: string[] | null;
          IPAMConfig?: { IPv4Address?: string; IPv6Address?: string } | null;
          IPAddress?: string;
          GlobalIPv6Address?: string;
          GwPriority?: number;
          DriverOpts?: Record<string, string> | null;
        }
      > | null;
      Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null> | null;
    };
  }

  export interface Image {
    Id: string;
    Created?: string;
    RepoTags?: string[] | null;
    RepoDigests?: string[] | null;
  }

  export interface Volume {
    CreatedAt: string;
    Driver: string;
    Labels: Record<string, string> | null;
    Mountpoint: string;
    Name: string;
    Options: Record<string, string> | null;
    Scope: string;
  }

  export interface Context {
    Name: string;
    Metadata?: { Description?: string };
    Endpoints?: { docker?: { Host: string; SkipTLSVerify?: boolean } };
  }

  export interface Network {
    Name: string;
    Id: string;
    Created: string;
    Scope: string;
    Driver: string;
    Internal?: boolean;
    Attachable?: boolean;
    EnableIPv4?: boolean;
    EnableIPv6: boolean;
    Options?: Record<string, string> | null;
    IPAM?: {
      Driver?: string;
      Options?: Record<string, string> | null;
      Config?: Array<{
        Subnet: string;
        Gateway?: string;
        IPRange?: string;
        AuxiliaryAddresses?: Record<string, string> | null;
      }> | null;
    };
    Labels: Record<string, string> | null;
  }
}

export interface CommandOutput {
  exitCode: ChildProcessSpawner.ExitCode;
  stdout: string;
  stderr: string;
}

export interface DockerOptions {
  /**
   * The Docker-compatible CLI to run, e.g. `"podman"`. The `DOCKER_BIN`
   * environment variable, when set, overrides it (per machine or CI).
   * @default "docker"
   */
  bin?: string;
}

/**
 * Extra environment for every Docker CLI invocation, layered over the
 * process environment (per-call variables still win). Scope it with
 * `Effect.provideService(DockerEnvironment, { BUILDX_BUILDER: "ci" })` to
 * target a buildx builder or Docker context without mutating `process.env`.
 * @default {}
 */
export const DockerEnvironment = Context.Reference<Record<string, string>>(
  "alchemy/Docker/DockerEnvironment",
  { defaultValue: () => ({}) },
);

/** The Docker CLI client, running `options.bin` (`DOCKER_BIN` overrides). */
export const dockerLive = (options: DockerOptions = {}) =>
  Layer.effect(Docker, makeDocker(options));

const makeDocker = (options: DockerOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const bin = yield* Config.String("DOCKER_BIN").pipe(
      Effect.orElseSucceed(() => options.bin ?? "docker"),
    );

    const run = (
      args: Array<string>,
      env?: Record<string, string>,
      tap: (
        stream: Stream.Stream<string, PlatformError, never>,
      ) => Stream.Stream<string, PlatformError, never> = Stream.tap(Effect.logDebug),
    ) =>
      Effect.gen(function* () {
        const ambient = yield* DockerEnvironment;
        return yield* spawner.spawn(
          ChildProcess.make(bin, args, {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            detached: false,
            env: { ...ambient, ...env },
            extendEnv: true,
          }),
        );
      }).pipe(
        Effect.flatMap((child) =>
          Effect.all(
            {
              exitCode: child.exitCode,
              stdout: child.stdout.pipe(
                Stream.decodeText,
                tap,
                Stream.mkString,
                Effect.map((stdout) => stdout.trim()),
              ),
              stderr: child.stderr.pipe(
                Stream.decodeText,
                tap,
                Stream.mkString,
                Effect.map((stderr) => stderr.trim()),
              ),
            },
            { concurrency: "unbounded" },
          ),
        ),
        Effect.mapError((error) =>
          systemError({
            _tag: "Unknown",
            args,
            // Name the CLI: a misconfigured `bin` / DOCKER_BIN fails here.
            description: `Failed to run \`${bin}\`; is it installed and on PATH?`,
            cause: error.reason,
          }),
        ),
        Effect.tap((result) => {
          if (result.exitCode === 0) return Effect.void;
          const stderr = result.stderr.replace(/^Error response from daemon: /, "");
          // Missing remote resources are not equivalent to a transport
          // failure such as SSH DNS, TLS credentials, or daemon availability.
          if (isMissingDockerResource(args, result.stderr)) {
            return systemError({ _tag: "NotFound", args, description: stderr });
          }
          if (stderr.match(/already exists/i)) {
            return systemError({ _tag: "AlreadyExists", args, description: stderr });
          }
          // An image a container still refers to: a removed service's task
          // can outlive it by a moment.
          if (stderr.match(/is using its referenced image/i)) {
            return systemError({ _tag: "Busy", args, description: stderr });
          }
          return systemError({
            _tag: "Unknown",
            args,
            description: `Command exited with code ${result.exitCode}: ${failureOutput(
              stderr,
              result.stdout,
            )}`,
          });
        }),
        Effect.scoped,
      );

    const runInspect = <T>(
      args: Array<string>,
      decode?: (stdout: string) => Effect.Effect<readonly [T, ...T[]], Schema.SchemaError>,
      description = "Docker inspect returned malformed JSON or an empty result.",
    ) =>
      run(args).pipe(
        Effect.flatMap(({ stdout }) => {
          const decoded: Effect.Effect<T, Schema.SchemaError> =
            decode === undefined
              ? decodeInspectResult(stdout).pipe(Effect.map(([item]) => item as T))
              : decode(stdout).pipe(Effect.map(([item]) => item));
          return decoded.pipe(
            Effect.mapError(() =>
              systemError({
                _tag: "InvalidData",
                args,
                description,
              }),
            ),
          );
        }),
      );

    // Merge `credentials` into the ambient auth config: the process's
    // DOCKER_AUTH_CONFIG, overlaid by one provided through DockerEnvironment
    // (as `run` layers DockerEnvironment over the process environment).
    // Merging, not replacing, keeps the user's own registry logins.
    const registryEnvironment = Effect.fn("registryEnvironment")(
      (credentials: RegistryCredentials) =>
        Effect.gen(function* () {
          const value = yield* Config.Redacted("DOCKER_AUTH_CONFIG").pipe(
            Config.withDefault(Redacted.make("{}")),
          );
          const base = yield* decodeRegistryAuthConfig(Redacted.value(value) || "{}");
          const ambient = yield* DockerEnvironment;
          const overlay =
            ambient.DOCKER_AUTH_CONFIG === undefined
              ? undefined
              : yield* decodeRegistryAuthConfig(ambient.DOCKER_AUTH_CONFIG || "{}");
          return { auths: { ...base.auths, ...overlay?.auths } };
        }).pipe(
          // Schema diagnostics may include credential input. Do not retain them.
          Effect.mapError(() =>
            systemError({
              _tag: "InvalidData",
              args: ["buildx", "build"],
              description: "Invalid DOCKER_AUTH_CONFIG; expected an auths map.",
            }),
          ),
          Effect.map((current) => {
            const auth = Base64.encode(
              `${credentials.username}:${Redacted.value(credentials.password)}`,
            );
            // Preserve Docker's file/helper fallback, contexts, and builders.
            return {
              DOCKER_AUTH_CONFIG: JSON.stringify({
                auths: { ...current.auths, [credentials.server]: { auth } },
              }),
            };
          }),
        ),
    );

    // How a build reaches a registry. Buildx 0.26 is the first release
    // embedding Docker CLI 28.3's DOCKER_AUTH_CONFIG credential store, so it
    // can `buildx build --push` straight from BuildKit. Older plugins (e.g.
    // the buildx bundled with Docker Desktop < 4.44) silently ignore the
    // variable, so the image is instead `--load`ed into the local store and
    // published with the isolated-config `push`. Without any buildx plugin
    // the legacy builder always loads, so a plain `image build` suffices.
    // Probed once per Docker service instance.
    const publication = yield* Effect.cached(
      Effect.gen(function* () {
        const version = yield* run(["buildx", "version"]).pipe(Effect.option);
        if (Option.isNone(version)) return "legacy" as const;
        // Numeric template captures can consume version separators as decimals.
        const match =
          /^github\.com\/docker\/buildx v?(\d+)\.(\d+)\.\d+(?:[-+][^\s]+)?(?:\s.*)?$/.exec(
            version.value.stdout,
          );
        if (!match) return "load" as const;
        const major = Number(match[1]);
        const minor = Number(match[2]);
        return major >= 1 || minor >= 26 ? ("export" as const) : ("load" as const);
      }),
    );

    const outputTap = (session?: Pick<ScopedPlanStatusSession, "note">) =>
      session
        ? Stream.tapSink(
            Sink.make<string>()(
              flow(
                Stream.splitLines,
                Stream.runForEach((line) => session.note(line, { kind: "output" })),
              ),
            ),
          )
        : undefined;

    // `podman push` prints no `digest:` line, and Podman's RepoDigests can
    // list a source digest under the pushed name, so Podman pushes report the
    // published digest through `--digestfile` instead. Probed once.
    const isPodman = yield* Effect.cached(
      run(["--version"]).pipe(
        Effect.map((result) => /^podman\b/i.test(result.stdout.trim())),
        Effect.orElseSucceed(() => false),
      ),
    );

    // Write the registry credentials directly into an isolated docker config
    // as a plaintext `auths` entry and skip `docker login` entirely.
    //
    // `docker login` is the wrong tool here: on macOS Docker Desktop it routes
    // through the shared `osxkeychain`/`desktop` credential helper *regardless*
    // of an isolated DOCKER_CONFIG, so concurrent deploys either race the system
    // keychain (`The specified item already exists in the keychain (-25299)`) or
    // land the credential in the helper — leaving this isolated config without
    // an `auths` entry, so the subsequent `docker push` fails with "no basic
    // auth credentials". Embedding the base64 `auth` inline (the same thing
    // `docker login` would write when no credsStore is configured) makes each
    // deploy fully self-contained: no credential helper, no keychain, no login
    // race. Only `push` and a credentialed `pull` read this config; `build`/`tag`
    // keep using the global docker config (buildx builders, `docker context`, etc. intact).
    const isolatedRegistryConfig = Effect.fn(function* (
      credentials: RegistryCredentials,
      context: Docker.Target | undefined,
    ) {
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-docker-" });
      // The isolated DOCKER_CONFIG holds none of the CLI's contexts. Ask the CLI
      // (same environment as the command) which context it would use, and copy just
      // that context's metadata and TLS material in. Portable endpoints already
      // carry their connection settings and do not require named context metadata.
      const selected =
        context ??
        (yield* run(["context", "show"]).pipe(
          Effect.map((result) => result.stdout),
          Effect.orElseSucceed(() => "default"),
        ));
      if (typeof selected === "string" && selected && selected !== "default") {
        const inspected = yield* runInspect<{
          Storage: { MetadataPath: string; TLSPath: string };
        }>(["context", "inspect", selected]);
        for (const [kind, source] of [
          ["meta", inspected.Storage.MetadataPath],
          ["tls", inspected.Storage.TLSPath],
        ] as const) {
          if (!(yield* fs.exists(source))) continue;
          const target = path.join(dir, "contexts", kind, path.basename(source));
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.copy(source, target);
        }
      }
      const config = yield* Effect.sync(() => {
        const auth = Buffer.from(
          `${credentials.username}:${Redacted.value(credentials.password)}`,
        ).toString("base64");
        return JSON.stringify({ auths: { [credentials.server]: { auth } } });
      });
      yield* fs.writeFileString(path.join(dir, "config.json"), config);
      return { dir, context: selected && selected !== "default" ? selected : context };
    });

    const push: Docker["Service"]["image"]["push"] = Effect.fn(
      function* (ref, credentials, platform, context, session) {
        const { dir, context: pushContext } = yield* isolatedRegistryConfig(credentials, context);
        const digestFile = path.join(dir, "digest");
        const digestArgs = (yield* isPodman) ? ["--digestfile", digestFile] : [];
        const result =
          platform === undefined
            ? yield* run(
                [...dockerTargetArgs(pushContext), "push", ...digestArgs, ref],
                { DOCKER_CONFIG: dir },
                outputTap(session),
              )
            : yield* run(
                [
                  ...dockerTargetArgs(pushContext),
                  "push",
                  "--platform",
                  platform,
                  ...digestArgs,
                  ref,
                ],
                { DOCKER_CONFIG: dir },
                outputTap(session),
              ).pipe(
                // Engines without the containerd image store reject `--platform`
                // on push; their local tag is already narrowed to the requested
                // platform by `pull --platform`, so a plain push is equivalent.
                Effect.catchIf(
                  (error) => /--platform|unknown flag|containerd/i.test(String(error)),
                  () =>
                    run(
                      [...dockerTargetArgs(pushContext), "push", ...digestArgs, ref],
                      { DOCKER_CONFIG: dir },
                      outputTap(session),
                    ),
                ),
              );
        if (digestArgs.length === 0) return result;
        const digest = (yield* fs
          .readFileString(digestFile)
          .pipe(Effect.orElseSucceed(() => ""))).trim();
        // Report it the way `docker push` does, so callers parse one format.
        return digest ? { ...result, stdout: `${result.stdout}\ndigest: ${digest}` } : result;
      },
      Effect.scoped,
      Effect.mapError(classifyDockerRegistryError),
    );

    return Docker.of({
      run,
      materialize: Effect.fn((options) =>
        Effect.forEach(
          [...options.files, { path: "Dockerfile", content: options.dockerfile }],
          (file) => {
            const fullPath = path.join(options.context, file.path);
            return fs
              .makeDirectory(path.dirname(fullPath), { recursive: true })
              .pipe(
                Effect.andThen(
                  typeof file.content === "string"
                    ? fs.writeFileString(fullPath, file.content)
                    : fs.writeFile(fullPath, file.content),
                ),
              );
          },
          { concurrency: "unbounded" },
        ),
      ),
      container: {
        create: ({ image, env, command, context, ...options }) =>
          // `--env KEY` (name-only) keeps values off CLI arguments; Docker
          // copies each value from the CLI process environment, so the
          // normalized container env must be passed to the child process.
          run(
            [
              ...dockerTargetArgs(context),
              "container",
              "create",
              ...formatArgs({ ...options, env: env ? Object.keys(env) : undefined }),
              image,
              ...(command ?? []),
            ],
            env,
          ),
        inspect: (name, context) =>
          runInspect<Docker.Container>(
            [...dockerTargetArgs(context), "container", "inspect", name],
            decodeContainerInspect,
            "Docker container inspect returned malformed JSON or an invalid container.",
          ),
        remove: (name, force, context) =>
          run([...dockerTargetArgs(context), "container", "rm", name, ...(force ? ["-f"] : [])]),
        start: (name, context) => run([...dockerTargetArgs(context), "container", "start", name]),
        unpause: (name, context) =>
          run([...dockerTargetArgs(context), "container", "unpause", name]),
        stop: (name, context) => run([...dockerTargetArgs(context), "container", "stop", name]),
      },
      image: {
        build: Effect.fn("Docker.image.build")(function* (
          { context: buildContext, engineContext, args, credentials, secrets, load, ...options },
          session,
          registry,
        ) {
          const tap = outputTap(session);
          const secret = buildSecrets(secrets);
          const buildArgs = [buildContext, ...formatArgs(options), ...secret.args, ...(args ?? [])];
          const engine = dockerTargetArgs(engineContext);
          if (registry === undefined) {
            const command =
              load && (yield* publication) !== "legacy"
                ? ["buildx", "build", "--load"]
                : ["image", "build"];
            return yield* run(
              [...engine, ...command, ...buildArgs],
              {
                ...(credentials ? yield* registryEnvironment(credentials) : undefined),
                ...secret.env,
              },
              tap,
            );
          }
          const mode = yield* publication;
          if (mode === "export") {
            // Export straight from BuildKit to the registry; the image never
            // round-trips through the local image store.
            const env = yield* registryEnvironment(registry);
            return yield* run(
              [...engine, "buildx", "build", "--push", ...buildArgs],
              { ...env, ...secret.env },
              tap,
            ).pipe(Effect.mapError(classifyDockerRegistryError));
          }
          // Older Buildx ignores DOCKER_AUTH_CONFIG, so a `--push` export
          // would fail with "no basic auth credentials". Build into the local
          // store and publish with the isolated-config `push` instead.
          // `--load` matters for non-loading builders (docker-container):
          // without it the result stays in the build cache and `push` sees no
          // such tag.
          yield* run(
            [
              ...engine,
              ...(mode === "load" ? ["buildx", "build", "--load"] : ["image", "build"]),
              ...buildArgs,
            ],
            secret.env,
            tap,
          );
          const [tag, ...tags] =
            typeof options.tag === "string" ? ([options.tag] as const) : options.tag;
          return yield* push(tag, registry, options.platform, engineContext, session).pipe(
            Effect.tap(() =>
              Effect.forEach(tags, (tag) =>
                push(tag, registry, options.platform, engineContext, session),
              ),
            ),
          );
        }),
        pull: Effect.fn(function* (ref, platform, context, session, credentials) {
          const isolated = credentials && (yield* isolatedRegistryConfig(credentials, context));
          return yield* run(
            [
              ...dockerTargetArgs(isolated ? isolated.context : context),
              "image",
              "pull",
              ref,
              ...(platform ? ["--platform", platform] : []),
            ],
            isolated && { DOCKER_CONFIG: isolated.dir },
            outputTap(session),
          );
        }, Effect.scoped),
        inspect: (ref, context) =>
          runInspect<Docker.Image>([...dockerTargetArgs(context), "image", "inspect", ref]),
        remove: (ref, force, context) =>
          run([
            ...dockerTargetArgs(context),
            "image",
            "rm",
            ...(Array.isArray(ref) ? ref : [ref]),
            ...(force ? ["-f"] : []),
          ]),
        tag: (source, target, context) =>
          run([...dockerTargetArgs(context), "image", "tag", source, target]),
        push,
      },
      volume: {
        create: ({ context, name, ...options }) =>
          run([
            ...dockerTargetArgs(context),
            "volume",
            "create",
            ...formatArgs(options),
            ...(name ? [name] : []),
          ]),
        remove: (name, context) => run([...dockerTargetArgs(context), "volume", "rm", name]),
        inspect: (name, context) =>
          runInspect<Docker.Volume>([...dockerTargetArgs(context), "volume", "inspect", name]),
      },
      context: {
        create: ({ name, description, docker }) =>
          run(["context", "create", name, ...formatArgs({ description, docker })]),
        update: ({ name, description, docker }) =>
          run(["context", "update", name, ...formatArgs({ description, docker })]),
        inspect: (name) => runInspect<Docker.Context>(["context", "inspect", name]),
        remove: (name, force) => run(["context", "rm", ...(force ? ["-f"] : []), name]),
      },
      network: {
        create: ({ name, driver, internal, attachable, ipv4, ipv6, opt, ipam, label, context }) =>
          run([
            ...dockerTargetArgs(context),
            "network",
            "create",
            ...formatArgs({
              driver,
              internal,
              attachable,
              ipv6,
              opt,
              "ipam-driver": ipam?.driver,
              "ipam-opt": ipam?.options,
              label,
            }),
            // Docker's boolean --ipv4=false needs an equals sign; the generic
            // CLI formatter intentionally skips false values elsewhere.
            ...(ipv4 === undefined ? [] : [`--ipv4=` + String(ipv4)]),
            ...(ipam?.config ?? []).flatMap(({ subnet, gateway, ipRange, auxAddresses }) => [
              "--subnet",
              subnet,
              ...(gateway === undefined ? [] : ["--gateway", gateway]),
              ...(ipRange === undefined ? [] : ["--ip-range", ipRange]),
              ...Object.entries(auxAddresses ?? {})
                .sort(([a], [b]) => a.localeCompare(b))
                .flatMap(([key, value]) => ["--aux-address", key + "=" + value]),
            ]),
            name,
          ]),
        connect: ({
          network,
          container,
          alias,
          ip,
          ip6,
          "gw-priority": gatewayPriority,
          "driver-opt": driverOpts,
          context,
        }) =>
          run([
            ...dockerTargetArgs(context),
            "network",
            "connect",
            ...formatArgs({
              alias,
              ip,
              ip6,
              "gw-priority": gatewayPriority,
              "driver-opt": driverOpts,
            }),
            network,
            container,
          ]),
        disconnect: ({ network, container, context }) =>
          run([...dockerTargetArgs(context), "network", "disconnect", network, container]),
        inspect: (name, context) =>
          runInspect<Docker.Network>([...dockerTargetArgs(context), "network", "inspect", name]),
        remove: (id, context) => run([...dockerTargetArgs(context), "network", "rm", id]),
      },
      swarm: {
        init: ({ context, ...options }) =>
          run([...dockerTargetArgs(context), "swarm", "init", ...formatArgs(options)]),
        info: (context) =>
          run([...dockerTargetArgs(context), "info", "--format", "{{json .Swarm}}"]).pipe(
            Effect.flatMap(({ stdout }) =>
              decodeSwarmInfo(stdout).pipe(
                Effect.mapError(() =>
                  systemError({
                    _tag: "InvalidData",
                    args: ["info", "--format", "{{json .Swarm}}"],
                    description: "Docker info returned malformed Swarm metadata.",
                  }),
                ),
              ),
            ),
          ),
        leave: (force, context) =>
          run([...dockerTargetArgs(context), "swarm", "leave", ...(force ? ["--force"] : [])]),
      },
      service: {
        create: ({ context, image, command, args, ...options }) =>
          run([
            ...dockerTargetArgs(context),
            "service",
            "create",
            ...formatArgs({ ...options }),
            image,
            ...(command ?? []),
            ...(args ?? []),
          ]),
        update: ({ context, id, ...options }) =>
          run([
            ...dockerTargetArgs(context),
            "service",
            "update",
            "--detach=false",
            ...formatArgs({ ...options }),
            id,
          ]),
        inspect: (id, context) => run([...dockerTargetArgs(context), "service", "inspect", id]),
        remove: (id, context) => run([...dockerTargetArgs(context), "service", "rm", id]),
      },
    });
  });

/** The Docker CLI client, running `docker` (or `DOCKER_BIN`). */
export const DockerLive = dockerLive();

export const dockerContextName = (context: Docker.ContextRef | undefined): string | undefined => {
  const value = typeof context === "string" ? context : context?.name;
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
};

/** Parse the same endpoint fields accepted by `docker context create --docker`. */
export const dockerEndpointFromSpec = (
  spec: string | undefined,
): Docker.EndpointTarget | undefined => {
  if (!spec) return undefined;
  const options = EffectRecord.fromEntries(
    spec.split(",").map((field) => {
      const separator = field.indexOf("=");
      return separator < 0
        ? ([field.trim(), ""] as const)
        : ([field.slice(0, separator).trim(), field.slice(separator + 1).trim()] as const);
    }),
  );
  // Docker accepts Go's boolean spellings. Reject an unrecognized value
  // instead of accidentally changing the TLS transport.
  return Schema.decodeUnknownOption(DockerEndpointSpec)(options).pipe(
    Option.map(({ host, ca, cert, key, "skip-tls-verify": skipTlsVerify }) => ({
      host,
      ...(ca ? { ca } : {}),
      ...(cert ? { cert } : {}),
      ...(key ? { key } : {}),
      ...(/^(?:true|t|1)$/i.test(skipTlsVerify ?? "") ? { skipTlsVerify: true } : {}),
    })),
    Option.getOrUndefined,
  );
};

/**
 * Resolve an Alchemy-managed context using its persisted endpoint instead of
 * requiring a context registered in this machine's Docker CLI config.
 *
 * A plain name or external `Context.lookup` still uses `--context` and
 * deliberately fails if that context is unavailable on the host.
 */
export const dockerContextTarget = (
  context: Docker.ContextRef | undefined,
): Docker.Target | undefined => {
  const name = dockerContextName(context);
  if (typeof context === "string") return name;
  if (context?.lookupOnly) return name;
  const persisted = dockerEndpointFromSpec(context?.dockerSpec);
  if (persisted) return persisted;

  // Legacy state pre-dating dockerSpec contains only the inspected endpoint.
  // SSH and local sockets need no additional TLS material, so they can still
  // be used portably. Do not infer unauthenticated TCP from a TLS context:
  // its certificate paths were not recorded in the old state.
  const older = context?.docker;
  const host = typeof older === "string" ? dockerEndpointFromSpec(older)?.host : older?.Host;
  return host && /^(?:ssh|unix|npipe):\/\//.test(host) ? { host } : name;
};

/**
 * The Docker endpoint identifies physical resources; TLS certificate paths and
 * verification flags only control how the client authenticates to it.
 * Rotating client credentials must not replace volumes, services or Swarms.
 */
export const dockerTargetIdentity = (target: Docker.Target | undefined): string =>
  target === undefined
    ? "default"
    : typeof target === "string"
      ? `context:${target}`
      : `endpoint:${target.host}`;

/** Whether two context references address the same Docker Engine endpoint. */
export const sameDockerContextTarget = (
  a: Docker.ContextRef | undefined,
  b: Docker.ContextRef | undefined,
): boolean =>
  dockerTargetIdentity(dockerContextTarget(a)) === dockerTargetIdentity(dockerContextTarget(b));

/** Whether two context references use the same client transport configuration. */
export const sameDockerContextConnection = (
  a: Docker.ContextRef | undefined,
  b: Docker.ContextRef | undefined,
): boolean => Equal.equals(dockerContextTarget(a), dockerContextTarget(b));

/**
 * Resolve an {@link Docker.EngineRef} to a local CLI context name, if present.
 *
 * @deprecated Prefer `dockerEngineTarget` for managed remote Engine endpoints.
 * Their destinations may be structured targets without a CLI context name.
 */
export const dockerEngineContextName = (ref: Docker.EngineRef | undefined): string | undefined => {
  if (typeof ref === "object" && ref !== null && "nodeId" in ref) {
    return typeof ref.context === "string" ? ref.context : undefined;
  }
  return dockerContextName(ref as Docker.ContextRef | undefined);
};

/** Resolve a Docker context or Swarm reference to a CLI-ready engine target. */
export const dockerEngineTarget = (
  ref: Docker.EngineRef | undefined,
): Docker.Target | undefined => {
  if (typeof ref === "object" && ref !== null && "nodeId" in ref) {
    return ref.context;
  }
  return dockerContextTarget(ref as Docker.ContextRef | undefined);
};

/** Whether two context or Swarm references address the same Docker Engine. */
export const sameDockerEngineTarget = (
  a: Docker.EngineRef | undefined,
  b: Docker.EngineRef | undefined,
): boolean =>
  dockerTargetIdentity(dockerEngineTarget(a)) === dockerTargetIdentity(dockerEngineTarget(b));

/** Whether two engine references use the same client transport configuration. */
export const sameDockerEngineConnection = (
  a: Docker.EngineRef | undefined,
  b: Docker.EngineRef | undefined,
): boolean => Equal.equals(dockerEngineTarget(a), dockerEngineTarget(b));

/** Only absent Docker objects, not unreachable daemons, have NotFound semantics. */
const isMissingDockerResource = (args: string[], stderr: string): boolean => {
  const diagnostic = stderr.replace(/^Error response from daemon:\s*/i, "").trim();
  // Only the daemon answers with this prefix, so an SSH/TLS transport
  // failure ("no such host", a missing socket) never reads as a missing
  // resource. Engines reached over TCP report a missing volume as
  // `get <name>: no such volume`; Docker Desktop says `volume <name> not found`.
  if (/^Error response from daemon:/i.test(stderr)) {
    return (
      /^no such (?:container|image|network|volume|service|object|secret|config)\b/i.test(
        diagnostic,
      ) ||
      /^(?:network|volume|service|container|image)\s+\S+\s+not found\b/i.test(diagnostic) ||
      /^get\s+\S+:\s+no such volume\b/i.test(diagnostic)
    );
  }
  // Podman quotes the name instead: `Error: no such volume "<name>"`.
  if (
    /^(?:Error:\s*)?no such (?:service|container|image|network|volume)\s*(?::|"[^"]*"\s*$)/i.test(
      diagnostic,
    )
  ) {
    return true;
  }
  // Podman ends a missing image with `failed to find image <ref>: <ref>: image not known`.
  if (/^Error:\s.*:\s*image not known\s*$/i.test(diagnostic)) {
    return true;
  }
  return (
    args[0] === "context" &&
    args[1] === "inspect" &&
    /^context\s+["'][^"']+["']:\s+context not found\b/i.test(diagnostic)
  );
};

/** Docker global flags: a portable endpoint bypasses local named contexts. */
export const dockerTargetArgs = (target: Docker.Target | undefined): string[] => {
  if (target === undefined) return [];
  if (typeof target === "string") return ["--context", target];
  const tlsFiles = target.ca !== undefined || target.cert !== undefined || target.key !== undefined;
  return [
    "--host",
    target.host,
    ...(target.ca ? ["--tlscacert", target.ca] : []),
    ...(target.cert ? ["--tlscert", target.cert] : []),
    ...(target.key ? ["--tlskey", target.key] : []),
    ...(target.skipTlsVerify ? ["--tls"] : tlsFiles ? ["--tlsverify"] : []),
  ];
};

export const dockerPhysicalName = (
  id: string,
  props: { name?: string } | undefined,
  instanceId: string,
  // Swarm service names are capped at 63 characters; other Docker object
  // names accept much longer values.
  maxLength = 128,
) =>
  props?.name
    ? Effect.succeed(props.name)
    : createPhysicalName({ id, instanceId, maxLength, lowercase: true });

/**
 * A failing `docker` command splits its diagnosis over both streams: the
 * builder writes the step log to one and the reason it stopped to the other,
 * and which carries which depends on the builder, the progress mode and
 * whether the output is a terminal. A build that fails inside a `RUN` step
 * therefore reports nothing but its exit code when only `stderr` is kept.
 * Keep both, the reason first, so the error says why the build failed.
 */
const failureOutput = (stderr: string, stdout: string) => {
  const output = [stderr, stdout].filter((text) => text.length > 0);
  return output.length > 0 ? output.join("\n") : "the command wrote no output.";
};

/** Constructs a PlatformError from a command execution result. */
const systemError = (input: {
  _tag: SystemErrorTag;
  args: Array<string>;
  description?: string;
  cause?: unknown;
}) =>
  new PlatformError(
    new SystemError({
      _tag: input._tag,
      module: "Docker",
      method: input.args.slice(0, 2).join("."),
      pathOrDescriptor: input.args.join(" "),
      description: input.description,
      cause: input.cause,
    }),
  );

/**
 * `--secret id=<id>,env=<var>` per secret, with each value under a generated
 * variable name: an id is the Dockerfile author's choice and may collide with
 * the environment Docker itself reads (`PATH`, `DOCKER_HOST`).
 */
const buildSecrets = (secrets: Record<string, string | Redacted.Redacted<string>> | undefined) => {
  const args: Array<string> = [];
  const env: Record<string, string> = {};
  Object.entries(secrets ?? {}).forEach(([id, value], index) => {
    const variable = `ALCHEMY_BUILD_SECRET_${index}`;
    args.push("--secret", `id=${id},env=${variable}`);
    env[variable] = reveal(value);
  });
  return { args, env };
};

/** Formats a set of options into a list of command-line arguments. */
const formatArgs = (
  options: Record<
    string,
    boolean | string | number | undefined | Record<string, string> | Array<string>
  >,
) => {
  const args: Array<string> = [];
  for (const [key, value] of Object.entries(options)) {
    // `0` is meaningful (`--replicas 0`, `--update-parallelism 0`), so only
    // absent, `false` and empty values are omitted.
    if (value === undefined || value === false || value === "") continue;
    const prefix = key.length > 1 ? `--${key}` : `-${key}`;
    if (value === true) {
      args.push(prefix);
    } else if (typeof value === "string") {
      args.push(prefix, value);
    } else if (typeof value === "number") {
      args.push(prefix, String(value));
    } else if (Array.isArray(value)) {
      for (const item of value) {
        args.push(prefix, item);
      }
    } else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        args.push(prefix, `${k}=${v}`);
      }
    }
  }
  return args;
};

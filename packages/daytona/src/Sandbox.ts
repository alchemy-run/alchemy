import * as previews from "@distilled.cloud/daytona/v2/previews";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import type * as Bundle from "alchemy/Bundle/Bundle";
import { deepEqual, isResolved } from "alchemy/Diff";
import type { MountCapability } from "alchemy/Mount";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { LookupMethod, Resource, ResourceBinding } from "alchemy/Resource";
import { createHostRuntimeContext, type HostRuntimeContext } from "alchemy/Runtime/Process";
import { type ServerHost } from "alchemy/Runtime/ServerHost";
import { Stack } from "alchemy/Stack";
import { reveal } from "alchemy/Util/Redaction";
import { sha256Object } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { maxSandboxTimeoutSeconds } from "./internal/Context.ts";
import {
  capabilitiesOf,
  checkSupport,
  derivedImagePrefix,
  ensureDerivedImage,
  installLinesOf,
  isMountCapability,
} from "./internal/Derived.ts";
import { deleteImageById } from "./internal/Images.ts";
import {
  ALCHEMY_LABEL_PREFIX,
  parsePortsLabel,
  PORTS_LABEL,
  createInternalLabels,
  definedLabels,
  hasAlchemyLabels,
  userLabels,
} from "./internal/Labels.ts";
import { resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import {
  toLifecyclePolicyRequest,
  toNetworkPolicyRequest,
  toSecretAttachments,
} from "./internal/Policies.ts";
import {
  bundleProgram,
  DEFAULT_PORT,
  deployProgram,
  isProgramRunning,
  type ProgramState,
} from "./internal/Program.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import { waitForStatus, waitUntilGone } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

/** An image, by name. Accepts a `Daytona.Image`, `{ name }`, or a string. */
export type SandboxImageRef = { readonly name: string } | string;
/** A snapshot, by name or id. Accepts a `Daytona.Snapshot` or `{ name }`. */
export type SandboxSnapshotRef = { readonly name: string } | string;
/** A volume, by id or name. Accepts a `Daytona.Volume`, `{ volumeId }`, or `{ name }`. */
export type SandboxVolumeRef = { readonly volumeId: string } | { readonly name: string };
/** A secret, by name. Accepts a `Daytona.Secret` or `{ name }`. */
export type SandboxSecretRef = { readonly name: string } | string;

/** A volume mounted into a Daytona sandbox. */
export interface SandboxMount {
  /** Volume to mount: a `Daytona.Volume`, `{ volumeId }`, or `{ name }`. */
  volume: Ref<SandboxVolumeRef>;
  /** Absolute path inside the sandbox. */
  path: string;
  /** Subdirectory (disk volume) or key prefix (bucket volume). */
  subpath?: string;
  /** Mount read-only (supported on bucket volumes). */
  readOnly?: boolean;
}

/** A volume a binding mounts into a sandbox (`Daytona.MountVolume`). */
export interface SandboxVolumeBinding {
  volumeId: string;
  path: string;
  subpath?: string;
  readOnly?: boolean;
}

/** What bindings attach to a sandbox that runs a program. */
export interface SandboxBinding {
  env?: Record<string, any>;
  mounts?: ReadonlyArray<SandboxVolumeBinding | MountCapability>;
}

/** Desired run state of a sandbox. */
export type SandboxRunState = "running" | "stopped" | "paused";

/** Outbound network policy for a Daytona sandbox. */
export interface SandboxNetworkPolicy {
  /** Block all egress except allowlisted CIDRs/domains. */
  blockAll?: boolean;
  /** Allowed IPv4 addresses and CIDR ranges. */
  allowCidrs?: string[];
  /** Allowed hostnames or `*.` wildcards. */
  allowDomains?: string[];
  /** Forward HTTP/HTTPS egress proxy. */
  outboundProxy?: {
    /** Proxy URL (`http://` or `https://`). */
    url: string;
    /** Project secret holding `username:password` basic auth credentials. */
    credentialsSecret?: Ref<SandboxSecretRef>;
  };
}

// Declared here rather than re-aliased from distilled, so a program's inferred
// `Daytona.Sandbox` type names them through this package.

/** Sandbox class: `"linux"`, `"macos"`, or `"gpu"`. */
export type SandboxClass = "linux" | "macos" | "gpu";

/** A GPU type (`"h100"`, or `"gb10"` for a whole NVIDIA DGX Spark), or several in order of preference. */
export type SandboxGpuType = sandboxes.GpuTypeSelector;

/** What a lifecycle timeout does to a sandbox: `stop`, `pause` or `delete`. */
export type LifecycleAction = "stop" | "pause" | "delete";

/** Linux desktop configuration for a sandbox. */
export interface DesktopConfig extends sandboxes.DesktopConfig {}

/** Automatic idle and wall-clock lifecycle policy for a Daytona sandbox. */
export interface SandboxLifecyclePolicy {
  /** Idle duration before `onIdleTimeout` runs (minimum 60 s; `0` or `-1` clears). */
  idleTimeout?: Duration.Input;
  /** Action on idle expiry (`stop`, `pause`, `delete`). */
  onIdleTimeout?: LifecycleAction;
  /**
   * Maximum lifetime before `onTimeout` runs. It can't be turned off, and it
   * restarts on every start and resume.
   * @default the project's default, else 300 s (Daytona's platform default);
   * for a sandbox with `main`, the organization's maximum
   */
  timeout?: Duration.Input;
  /** Action on timeout (`stop`, `pause`, `delete`). */
  onTimeout?: LifecycleAction;
  /**
   * Start a stopped persistent Linux sandbox when a request reaches one of its
   * signed preview URLs (`previews.createSandboxSignedPreviewUrl`). Until the
   * app listens on the port, those requests get 502 (`BAD_GATEWAY` from
   * `DAYTONA_PROXY`), the same answer a broken app gets: retry, or call
   * `waitUntilReady({ port })` first. Public and token preview URLs answer 409
   * `SANDBOX_NOT_RUNNING` and don't start it.
   */
  wakeOnRequest?: boolean;
}

/** Preview port exposure declaration. */
export interface SandboxPortExposure {
  /** TCP port number inside the sandbox. */
  port: number;
  /** Whether preview URLs work without a preview token. @default false */
  public?: boolean;
}

export interface SandboxProps extends PlatformProps {
  /**
   * Sandbox name. If omitted, a unique name is generated from the stack,
   * stage, and logical ID. Changing it replaces the sandbox.
   */
  name?: string;
  /**
   * Sandbox class: `"linux"` (default), `"macos"`, or `"gpu"` (a Linux
   * virtual machine with whole GPUs passed through; needs `image`, and the
   * organization's GPU access). Changing it replaces the sandbox.
   * @default "linux"
   */
  class?: SandboxClass;
  /**
   * Number of GPUs (`class: "gpu"` only). Each is a whole card no other
   * sandbox uses; must be 1 with `gpuType: "gb10"`. Changing replaces.
   * @default 1
   */
  gpu?: number;
  /**
   * GPU type (`class: "gpu"` only): `"h100"`, `"gb10"` (a whole DGX Spark),
   * or several in order of preference; the `gpuType` attribute reports the
   * one the sandbox got. Changing replaces.
   */
  gpuType?: SandboxGpuType;
  /**
   * Nested virtualization (Linux only): the sandbox boots with `/dev/kvm`, so
   * it can run virtual machines of its own. Needs the organization's kvm
   * sandboxes. A kvm sandbox can't be `persistent` or have `mounts`,
   * `secrets`, a `desktop` or a `networkPolicy`. Changing replaces.
   * @default false
   */
  kvm?: boolean;
  /**
   * Image to boot from (a `Daytona.Image`, `{ name }`, or image name/ID).
   * Omit on Linux to boot the platform default image. Changing it replaces
   * the sandbox. Exclusive with `snapshot`.
   */
  image?: Ref<SandboxImageRef>;
  /**
   * Full memory+disk snapshot to restore from (`Daytona.Snapshot`, `{ name }`,
   * or snapshot ID/name). Exclusive with `image` and `class: "macos"`.
   * Changing it replaces the sandbox.
   */
  snapshot?: Ref<SandboxSnapshotRef>;
  /**
   * Reserved CPU cores (Linux: 1 core = 2 vCPUs; macOS: Apple Silicon cores, min 4).
   * Changing it replaces the sandbox; removing it keeps the current value.
   */
  cpu?: number;
  /** Maximum CPU cores (Linux). Changing replaces; removing keeps the current value. */
  coresMax?: number;
  /** Reserved memory in MiB. Changing replaces; removing keeps the current value. */
  memoryMib?: number;
  /** Maximum memory in MiB (Linux). Changing replaces. */
  memoryMaxMib?: number;
  /** Writable disk size in MiB. Changing replaces; removing keeps the current value. */
  diskMib?: number;
  /** Maximum writable disk size in MiB (Linux). Changing replaces. */
  diskMaxMib?: number;
  /** CPU architecture (`amd64`, `arm64`, Linux). Changing replaces. */
  cpuArch?: string;
  /** Preferred CPU type (Linux). Changing replaces. */
  cpuType?: string;
  /** Linux desktop configuration (`xfce` or `gnome`). Changing replaces. */
  desktop?: DesktopConfig;
  /** Mac reservation ID, or `"new"` to reserve one with the sandbox (macOS only; a paid, per-period rental). Changing replaces. */
  reservation?: string;
  /** Auto-renew a reservation bought via `reservation: "new"` (macOS only). Changing replaces. */
  autoRenew?: boolean;
  /** Default OS user (Linux). Changing replaces. */
  user?: string;
  /**
   * Environment variables. Without `main`, these are the sandbox's env vars
   * (changing replaces). With `main`, these are the program's env vars
   * (changing restarts the program in place).
   */
  env?: Record<string, any>;
  /**
   * Project secrets attached to the sandbox, keyed by environment variable
   * name. Updated in place with ETag concurrency control. Daytona doesn't
   * yet put a secret under a variable of another name, so each key must be the
   * secret's name.
   */
  secrets?: Record<string, Ref<SandboxSecretRef>>;
  /** User-defined labels. Updated in place. Keys starting with `alchemy.` are reserved and ignored. */
  labels?: Record<string, string>;
  /** Outbound egress network policy. Updated in place with ETag concurrency control. */
  networkPolicy?: SandboxNetworkPolicy;
  /**
   * Automatic idle and wall-clock lifecycle policy. Updated in place. Fields
   * left out come from the project's lifecycle defaults, then the platform's:
   * a 300 s timeout that pauses a persistent sandbox and deletes an ephemeral
   * one. A sandbox with a `main` program defaults to no idle expiry and the
   * longest timeout the organization allows (its plan's cap, such as 24 hours),
   * read from the organization's limits at deploy, so it keeps serving until
   * then. That maximum wins over the project's timeout default. Reading the
   * limits needs a signed-in session or a key with `read:limits`; without one,
   * the deploy logs a warning and leaves the project's or platform's timeout. Set `timeout` and
   * `onTimeout` to choose otherwise.
   */
  lifecyclePolicy?: SandboxLifecyclePolicy;
  /**
   * Whether the sandbox keeps its disk across stop/start and memory across
   * pause/resume. Required for `state: "stopped"` or `"paused"` on Linux.
   * Changing replaces.
   * @default false
   */
  persistent?: boolean;
  /** Run on discounted interruptible capacity (Linux). Changing replaces. @default false */
  spot?: boolean;
  /** Region ID (e.g. `us`, `eu`, `earth`). Changing replaces. */
  regionId?: string;
  /**
   * Volumes to mount. A program's `Daytona.MountVolume` bindings add to
   * them. Changing mounts replaces the sandbox.
   */
  mounts?: SandboxMount[];
  /** Ports exposed as preview URLs. Updated in place. */
  ports?: SandboxPortExposure[];
  /**
   * Desired run state: `"running"`, `"stopped"`, or `"paused"`. Updated in place.
   * @default "running"
   */
  state?: SandboxRunState;
  /**
   * Module entrypoint of a program to run inside the sandbox (`import.meta.url`
   * in the Effect class form, or a relative handler path in the async form).
   * Code changes upload the new bundle and restart the process without
   * replacing the sandbox. The program runs with `node`, so boot from an image
   * that has it (e.g. a `Daytona.Image` of `node:22-bookworm`); the platform
   * default image does not.
   */
  main?: string;
  /**
   * Port the `main` program listens on. Written to `PORT` and exposed as `url`.
   * @default 3000
   */
  port?: number;
  /** Whether the `main` program's preview port is public. @default false */
  public?: boolean;
  /** Named export to load from `main`. @default "default" */
  handler?: string;
  /** Bundler configuration for `main`. */
  build?: Bundle.BundleConfig;
}

export interface SandboxAttributes {
  /** Sandbox ID. */
  sandboxId: string;
  /** Sandbox name. */
  name: string;
  /** Sandbox class (`linux`, `macos`, or `gpu`). */
  class: SandboxClass;
  /** Number of GPUs, for a `gpu` sandbox. */
  gpuCount?: number | undefined;
  /** The GPU type the sandbox was placed on (`h100`, `gb10`, …), once known. */
  gpuType?: string | undefined;
  /** Whether the sandbox has nested virtualization (`/dev/kvm`). */
  kvm?: boolean | undefined;
  /** Current lifecycle status (`running`, `stopped`, `paused`, …). */
  status: string;
  /** Region the sandbox runs in. */
  regionId: string;
  /** Reserved CPU cores. */
  cpu: number;
  /** Maximum CPU cores. */
  coresMax: number;
  /** Reserved memory in MiB. */
  memoryMib: number;
  /** Writable disk in MiB. */
  diskMib: number;
  /** Whether disk persists across stop/start. */
  persistent: boolean;
  /** Image name or ID it booted from, if any. */
  image: string | undefined;
  /** Image ID it booted from, if any. */
  imageId?: string | undefined;
  /** Snapshot name or ID it restored from, if any. */
  snapshot: string | undefined;
  /** Snapshot ID it restored from, if any. */
  snapshotId?: string | undefined;
  /** Mac reservation ID, for macOS sandboxes. */
  reservationId: string | undefined;
  /** User-defined labels (excluding Alchemy ownership labels). */
  labels: Record<string, string>;
  /** Base URL of the sandbox's toolbox proxy. */
  toolboxProxyUrl: string | undefined;
  /** Exposed preview URLs keyed by port number. */
  previewUrls: Record<number, string>;
  /** Ports managed directly by this `Sandbox`'s `ports` prop. */
  managedPorts?: number[];
  /** Preview URL of the `main` program's port, when `main` is set. */
  url: string | undefined;
  /** Running program state, when `main` is set. */
  program: ProgramState | undefined;
  /** Derived image built for `alchemy/Mount` capabilities, deleted with the sandbox. */
  derivedImage: string | undefined;
  /**
   * Volumes the sandbox was created with. Daytona fixes mounts at create and
   * doesn't report them back, so this is what the sandbox actually mounts.
   */
  mounts?: SandboxVolumeBinding[] | undefined;
  /**
   * SHA-256 of each create-only prop's value (the boot `image` or `snapshot`
   * name as declared, `regionId` as declared,
   * `memoryMaxMib`, `diskMaxMib`, `cpuArch`, `cpuType`, `desktop`, `user`,
   * `env` without `main`, `spot`, `autoRenew`) when the sandbox was created.
   * Daytona fixes these at create and doesn't report them back, so a change
   * is judged against this. The `env` digest is kept `Redacted`, so state
   * encryption covers it. Absent on an adopted sandbox until it is reconciled.
   */
  createOnly?: Record<string, string | Redacted.Redacted<string>> | undefined;
}

export type Sandbox = Resource<
  "Daytona.Sandboxes.Sandbox",
  SandboxProps,
  SandboxAttributes,
  SandboxBinding,
  Providers,
  SandboxLookup
>;

/** Props for {@link Sandbox.lookup}: find a sandbox by ID. */
export interface SandboxLookup {
  /** Sandbox ID. */
  id: string;
}

export type SandboxServices = ServerHost;
export type SandboxShape = Main<SandboxServices>;
export type SandboxRuntimeContext = HostRuntimeContext;

/**
 * A Daytona sandbox: an isolated Linux or macOS VM with its own
 * filesystem, processes, preview ports, secrets, and egress network policy.
 * The stack owns the sandbox: it creates it, converges its labels, ports,
 * secrets, network and lifecycle policy, and run `state` in place, and
 * deletes it on destroy. It does not own the {@link Image}, {@link Snapshot}
 * or {@link Volume} it boots from or mounts; declare those separately.
 *
 * It takes three forms:
 * - **A plain sandbox** (no `main`): a dev box, preview environment or agent
 *   workspace you reach at runtime with `ConnectSandbox`.
 * - **Async form** (`Daytona.Sandbox("Api", { main: "./src/api.ts", env })`):
 *   bundles an ordinary `{ fetch(request, env) }` module, served with Node on
 *   `port`, with typed `Daytona.InferEnv<typeof Api>`. Nothing from
 *   Alchemy or Effect is bundled.
 * - **Effect class form** (`class Api extends Daytona.Sandbox<Api>()(...)`):
 *   resolves Alchemy bindings at deploy time and runs an Effect HTTP server
 *   and background `host.run` loops inside the sandbox.
 *
 * With `main`, Alchemy bundles the program, uploads it into the sandbox, runs
 * it with `node`, and exposes `port` as `url`. A code or `env` change
 * restarts the program in place without replacing the sandbox.
 *
 * :::caution[Every sandbox has a wall-clock timeout]
 * `lifecyclePolicy.timeout` can't be turned off, and it restarts on every
 * start and resume. Left unset it comes from the project's lifecycle
 * defaults, else Daytona's 300 s, after which an ephemeral sandbox is deleted
 * and a persistent one paused. A sandbox with `main` defaults instead to the
 * longest timeout the organization allows (its plan's cap, such as 24
 * hours); after that its `onTimeout` action runs, so set `persistent`,
 * `onTimeout` and `wakeOnRequest` for a server that should come back on
 * traffic.
 * :::
 *
 * :::caution[A program must listen within 60 seconds]
 * The program runs with the image's `node`, and Daytona's default image has
 * none: boot from an image that has it, such as a `Daytona.Image` of
 * `node:22-bookworm`. The deploy fails with `ProgramStartFailed`, showing the
 * end of stderr, when the process exits or doesn't listen on `port` within
 * 60 seconds.
 * :::
 *
 * :::caution[Mounts are fixed when the sandbox is created]
 * Changing `mounts`, or a program's `MountVolume` bindings, replaces the
 * sandbox. A sandbox with a volume mounted can't be paused or snapshotted.
 * :::
 *
 * ### Creating a Linux Sandbox
 * **Example:** Persistent Linux dev box from an image
 * ```typescript
 * export const Base = Daytona.Image("Base", { image: "node:22-bookworm" });
 *
 * export const DevBox = Daytona.Sandbox("DevBox", {
 *   image: Base,
 *   persistent: true,
 *   cpu: 2,
 *   memoryMib: 4096,
 *   lifecyclePolicy: {
 *     idleTimeout: "30 minutes",
 *     onIdleTimeout: "stop",
 *     wakeOnRequest: true,
 *   },
 * });
 * ```
 *
 * ### Stopping and Pausing
 * A stopped sandbox wakes fastest: starting one takes about 0.6–0.85 s,
 * while resuming a paused one takes about 2.5 s. Stop keeps the disk; pause
 * also keeps memory and running processes. Prefer stop unless memory and
 * running processes must survive. Both need `persistent: true`.
 *
 * **Example:** Keep a dev box stopped between sessions
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const DevBox = Daytona.Sandbox("DevBox", {
 *   image: Base,
 *   persistent: true,
 *   state: "stopped",
 * });
 * ```
 *
 * **Example:** Pause an agent whose processes must survive idle time
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Agent = Daytona.Sandbox("Agent", {
 *   image: Base,
 *   persistent: true,
 *   lifecyclePolicy: { idleTimeout: "10 minutes", onIdleTimeout: "pause" },
 * });
 * ```
 *
 * ### Restoring from a Snapshot
 * Restoring a full memory and disk snapshot takes about 2.7 s and brings back
 * its running processes. The sandbox keeps the snapshot's resources, env,
 * secrets, network policy and volumes.
 *
 * **Example:** Boot from a checkpoint captured at deploy
 * ```typescript
 * import { DevBox } from "./sandboxes.ts";
 *
 * export const Checkpoint = Daytona.Snapshot("Checkpoint", { sandbox: DevBox });
 *
 * export const Restored = Daytona.Sandbox("Restored", {
 *   snapshot: Checkpoint,
 * });
 * ```
 *
 * ### Creating a macOS Sandbox
 * **Example:** Persistent Apple Silicon sandbox on a reservation
 * ```typescript
 * export const MacBox = Daytona.Sandbox("MacBox", {
 *   class: "macos",
 *   image: "base-macos",
 *   persistent: true,
 *   reservation: "new", // or the id of a reservation you already have
 * });
 * ```
 *
 * ### Creating a GPU Sandbox
 * A GPU sandbox is a Linux virtual machine with whole GPUs passed through.
 * It needs the organization's GPU access; without it the deploy fails with
 * `GpuAccessUnderReview` or `FeatureNotEnabled`.
 *
 * **Example:** One H100 for a training job
 * ```typescript
 * export const Cuda = Daytona.Image("Cuda", { image: "nvidia/cuda:12.6.2-runtime-ubuntu24.04" });
 *
 * export const Trainer = Daytona.Sandbox("Trainer", {
 *   class: "gpu",
 *   image: Cuda,
 *   gpu: 1,
 *   gpuType: ["h100", "gb10"], // the first type with capacity
 * });
 * ```
 *
 * ### Nested Virtualization
 * **Example:** A sandbox that runs its own virtual machines
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const VmHost = Daytona.Sandbox("VmHost", { image: Base, kvm: true });
 * ```
 *
 * ### Network Policy and Secrets
 * **Example:** Default-deny egress with allowed domains and injected secrets
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const NpmToken = Daytona.Secret("NpmToken", {
 *   name: "NPM_TOKEN",
 *   value: Config.Redacted("NPM_TOKEN"),
 *   allowedDomains: ["registry.npmjs.org"],
 * });
 *
 * export const Locked = Daytona.Sandbox("Locked", {
 *   image: Base,
 *   secrets: { NPM_TOKEN: NpmToken },
 *   networkPolicy: {
 *     blockAll: true,
 *     allowDomains: ["github.com", "registry.npmjs.org"],
 *   },
 * });
 * ```
 *
 * ### Mounting Volumes
 * **Example:** Attach disk and read-only bucket volumes
 * ```typescript
 * import { Base } from "./images.ts";
 * import { Cache, Datasets } from "./volumes.ts";
 *
 * export const Builder = Daytona.Sandbox("Builder", {
 *   image: Base,
 *   mounts: [
 *     { volume: Cache, path: "/cache" },
 *     { volume: Datasets, path: "/datasets", readOnly: true },
 *   ],
 * });
 * ```
 *
 * ### Exposing Preview Ports
 * **Example:** Expose port 8080 with a preview URL
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Preview = Daytona.Sandbox("Preview", {
 *   image: Base,
 *   ports: [{ port: 8080, public: true }],
 * });
 * ```
 *
 * ### Async Sandbox Program
 * **Example:** Plain async `{ fetch }` handler with `InferEnv`
 * ```typescript
 * // alchemy.run.ts
 * import { Base } from "./images.ts";
 *
 * export const Ping = Daytona.Sandbox("Ping", {
 *   image: Base,
 *   main: "./src/ping.ts",
 *   public: true,
 *   env: { GREETING: "hello" },
 * });
 * export type PingEnv = Daytona.InferEnv<typeof Ping>;
 *
 * // src/ping.ts
 * import type { PingEnv } from "../alchemy.run.ts";
 * export default {
 *   async fetch(_request: Request, env: PingEnv) {
 *     return new Response(env.GREETING);
 *   },
 * };
 * ```
 *
 * ### Effect Sandbox Program
 * A sandbox can run code that isn't yours, so a binding that carries a
 * credential (`CreateSandboxHttp`, `ConnectSandboxHttp`, …) keeps it in a
 * gateway. For a sandbox that runs only your own code, provide
 * `Gateway.Unprotected` (`alchemy/Gateway`) to keep it in the sandbox instead;
 * without either, the deploy fails. `MountVolume` needs neither.
 *
 * **Example:** Effect HTTP server with mounted volume
 * ```typescript
 * import * as FileSystem from "effect/FileSystem";
 * import { Base } from "./images.ts";
 * import { Data } from "./volumes.ts";
 *
 * export default class Agent extends Daytona.Sandbox<Agent>()(
 *   "Agent",
 *   { image: Base, main: import.meta.url, public: true },
 *   Effect.gen(function* () {
 *     const data = yield* Daytona.MountVolume(Data, { path: "/data" });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const entries = yield* fs.readDirectory(data.path);
 *         return yield* HttpServerResponse.json(entries);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.MountVolumeLive)),
 * ) {}
 * ```
 *
 * **Example:** A background loop beside the HTTP server
 * ```typescript
 * import { ServerHost } from "alchemy/Runtime/ServerHost";
 * import { Base } from "./images.ts";
 *
 * export default class Poller extends Daytona.Sandbox<Poller>()(
 *   "Poller",
 *   { image: Base, main: import.meta.url },
 *   Effect.gen(function* () {
 *     const host = yield* ServerHost;
 *     yield* host.run(
 *       Effect.logInfo("tick").pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid),
 *     );
 *     return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
 *   }),
 * ) {}
 * ```
 *
 * ### Configuration
 * **Example:** A public program on port 8080
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Api = Daytona.Sandbox("Api", {
 *   image: Base,
 *   main: "./src/api.ts",
 *   port: 8080, // written to PORT and exposed as `url`
 *   public: true, // no preview token needed
 * });
 * ```
 *
 * **Example:** A server that pauses on its timeout, with wake on request
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Api = Daytona.Sandbox("Api", {
 *   image: Base,
 *   main: "./src/api.ts",
 *   persistent: true,
 *   lifecyclePolicy: { timeout: "8 hours", onTimeout: "pause", wakeOnRequest: true },
 * });
 * ```
 *
 * **Example:** Resources, region and interruptible capacity
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Batch = Daytona.Sandbox("Batch", {
 *   image: Base,
 *   cpu: 4, // 1 core = 2 vCPUs
 *   coresMax: 8,
 *   memoryMib: 8192,
 *   diskMib: 20480,
 *   regionId: "eu",
 *   spot: true,
 * });
 * ```
 *
 * **Example:** Program environment
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * // Changing `env` restarts the program in place.
 * export const Api = Daytona.Sandbox("Api", {
 *   image: Base,
 *   main: "./src/api.ts",
 *   env: { LOG_LEVEL: "debug", UPSTREAM_URL: "https://api.example.com" },
 * });
 * ```
 *
 * ### Packaging
 * `main` is bundled with rolldown into one ESM file for Node at deploy, and
 * only the bundle is uploaded. Install system packages and anything the
 * program runs as a separate process into its {@link Image} with `run`.
 * `build` takes rolldown `input` / `output` overrides.
 *
 * **Example:** Serve a named export, minified with source maps
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Api = Daytona.Sandbox("Api", {
 *   image: Base,
 *   main: "./src/server.ts",
 *   handler: "api", // `export const api = { fetch }`
 *   build: { output: { minify: true, sourcemap: true } },
 * });
 * ```
 *
 * **Example:** Tools the program shells out to, installed in the image
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Tools = Daytona.Image("Tools", {
 *   from: Base,
 *   run: ["apt-get update && apt-get install -y ffmpeg"],
 * });
 * export const Transcoder = Daytona.Sandbox("Transcoder", { image: Tools, main: "./src/transcode.ts" });
 * ```
 *
 * ### Sandbox Bindings
 * A program can create sandboxes of its own, or drive a declared one. Each
 * binding mints a project API key for this sandbox at deploy.
 *
 * **Example:** Create per-request sandboxes from a sandbox program
 * ```typescript
 * import * as Gateway from "alchemy/Gateway";
 * import { Base } from "./images.ts";
 * import { DevBox } from "./sandboxes.ts";
 *
 * export default class Orchestrator extends Daytona.Sandbox<Orchestrator>()(
 *   "Orchestrator",
 *   { image: Base, main: import.meta.url, public: true },
 *   Effect.gen(function* () {
 *     // init
 *     const sandboxes = yield* Daytona.CreateSandbox(Base, { prefix: "job-" });
 *     const devBox = yield* Daytona.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const job = yield* sandboxes.create({ name: "job-build" });
 *         const out = yield* job.exec("node -v");
 *         yield* sandboxes.delete(job.sandboxId);
 *         const status = yield* devBox.exec("git status");
 *         return yield* HttpServerResponse.json({ out, status });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(
 *         Daytona.CreateSandboxHttp,
 *         Daytona.ConnectSandboxHttp,
 *         // This sandbox runs only our code, so its keys may live in it.
 *         Gateway.Unprotected,
 *       ),
 *     ),
 *   ),
 * ) {}
 * ```
 *
 * ### Image and Snapshot Bindings
 * **Example:** Checkpoint and capture the sandboxes a program creates
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox({ prefix: "job-" });
 * const images = yield* Daytona.CreateImage({ prefix: "job-" });
 * const snapshots = yield* Daytona.CreateSnapshot({ prefix: "job-" });
 * // runtime
 * const job = yield* sandboxes.create({ name: "job-build", persistent: true });
 * const image = yield* images.capture({ sandboxId: job.sandboxId, name: "job-warm" });
 * const snap = yield* snapshots.capture({ sandboxId: job.sandboxId, name: "job-ckpt" });
 * // provide Daytona.CreateSandboxHttp, Daytona.CreateImageHttp and Daytona.CreateSnapshotHttp
 * ```
 *
 * ### Secret Bindings
 * **Example:** Store a per-user token and attach it to the user's sandbox
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox();
 * const secrets = yield* Daytona.CreateSecret({ prefix: "USER_" });
 * // runtime
 * const id = "alice";
 * const token = Redacted.make("ghp_...");
 * yield* secrets.set({ name: `USER_${id}_GH`, value: token, allowedDomains: ["api.github.com"] });
 * const box = yield* sandboxes.create({ secrets: { [`USER_${id}_GH`]: `USER_${id}_GH` } });
 * // provide Daytona.CreateSandboxHttp and Daytona.CreateSecretHttp
 * ```
 *
 * ### Volume Bindings
 * **Example:** Mount a declared volume, and create one per user
 * ```typescript
 * import { Data } from "./volumes.ts";
 *
 * // init: MountVolume attaches the volume to this sandbox; it needs no key
 * const data = yield* Daytona.MountVolume(Data, { path: "/data" });
 * const sandboxes = yield* Daytona.CreateSandbox();
 * const volumes = yield* Daytona.CreateVolume({ prefix: "user-" });
 * // runtime
 * const id = "alice";
 * const home = yield* volumes.getOrCreate({ name: `user-${id}`, sizeGib: 10 });
 * const box = yield* sandboxes.create({ mounts: [{ volume: home, path: "/home/daytona/work" }] });
 * // provide Daytona.MountVolumeLive, Daytona.CreateSandboxHttp and Daytona.CreateVolumeHttp
 * ```
 *
 * ### Usage and Organization Bindings
 * **Example:** Read spend and audit logs
 * ```typescript
 * // init
 * const usage = yield* Daytona.ReadUsage();
 * const org = yield* Daytona.ReadOrganization();
 * // runtime
 * const budget = yield* usage.getUsageBudget();
 * const logs = yield* org.listAuditLogs({ limit: 20 });
 * // provide Daytona.ReadUsageHttp and Daytona.ReadOrganizationHttp
 * ```
 *
 * ### Connecting from Another Host
 * **Example:** Drive this sandbox from a Worker
 * ```typescript
 * import { DevBox } from "./sandboxes.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const devBox = yield* Daytona.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const result = yield* devBox.exec("uname -a");
 *         return yield* HttpServerResponse.json(result);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Looking up an Existing Sandbox
 * **Example:** Reference a sandbox managed outside this stack
 * ```typescript
 * const existing = Daytona.Sandbox.lookup({ id: "sbx_123" });
 * ```
 *
 * @resource
 * @product Sandbox
 */
export const Sandbox: Platform<Sandbox, SandboxServices, SandboxShape, SandboxRuntimeContext> &
  LookupMethod<Sandbox> = Platform("Daytona.Sandboxes.Sandbox", {
  createRuntimeContext: createHostRuntimeContext("Daytona.Sandboxes.Sandbox"),
  // A sandbox runs code that may not be yours: bindings keep their
  // credentials in a gateway, or need `Gateway.Unprotected`.
  sandbox: {},
  transformProps: (_id, props: SandboxProps) =>
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) return props;
      // `Effect.isEffect` narrows to `Effect<unknown, unknown, unknown>`, which
      // drops the declaration's attribute type. A `Ref` prop's Effect arm is
      // `Effect<T, never, Providers>` (see `internal/Ref.ts`), so restore it.
      const ref = <T>(value: T) =>
        Effect.isEffect(value)
          ? (value as unknown as Effect.Effect<T, never, Providers>)
          : Effect.succeed(value);
      return {
        ...props,
        image: props.image === undefined ? undefined : yield* ref(props.image),
        snapshot: props.snapshot === undefined ? undefined : yield* ref(props.snapshot),
        reservation: props.reservation === undefined ? undefined : yield* ref(props.reservation),
        secrets:
          props.secrets === undefined
            ? undefined
            : Object.fromEntries(
                yield* Effect.forEach(Object.entries(props.secrets), ([key, value]) =>
                  Effect.map(ref(value), (r) => [key, r] as const),
                ),
              ),
        networkPolicy:
          props.networkPolicy?.outboundProxy?.credentialsSecret !== undefined
            ? {
                ...props.networkPolicy,
                outboundProxy: {
                  ...props.networkPolicy.outboundProxy,
                  credentialsSecret: yield* ref(
                    props.networkPolicy.outboundProxy.credentialsSecret,
                  ),
                },
              }
            : props.networkPolicy,
        mounts:
          props.mounts === undefined
            ? undefined
            : yield* Effect.forEach(props.mounts, (mount) =>
                Effect.map(ref(mount.volume), (volume) => ({ ...mount, volume })),
              ),
      };
    }),
});

const resolveImageName = (ref: Ref<SandboxImageRef> | undefined): string | undefined => {
  if (ref === undefined) return undefined;
  const val = resolved(ref);
  return typeof val === "string" ? val : val.name;
};

const resolveSnapshotName = (ref: Ref<SandboxSnapshotRef> | undefined): string | undefined => {
  if (ref === undefined) return undefined;
  const val = resolved(ref);
  return typeof val === "string" ? val : val.name;
};

const resolveVolumeKey = (ref: Ref<SandboxVolumeRef>): string => {
  const val = resolved(ref);
  if (typeof val !== "object" || val === null) return "(unresolved)";
  if ("volumeId" in val && typeof val.volumeId === "string") return val.volumeId;
  if ("name" in val && typeof val.name === "string") return val.name;
  return "(unresolved)";
};

/**
 * Daytona mounts a volume at most once per sandbox. Mounts are compared by the
 * reference they give, so one volume referenced once by id and once by name
 * reaches Daytona, which rejects the create.
 */
export class VolumeMountedTwice extends Data.TaggedError("Daytona.VolumeMountedTwice")<{
  readonly volume: string;
  readonly paths: ReadonlyArray<string>;
}> {
  override get message() {
    return `Volume ${this.volume} is mounted at ${this.paths.join(", ")}; a Daytona sandbox can mount a volume only once (use subpaths of one mount instead)`;
  }
}

/** A protected sandbox failed; recovering it would delete it. */
export class ProtectedSandboxFailed extends Data.TaggedError("Daytona.ProtectedSandboxFailed")<{
  readonly sandboxId: string;
}> {
  override get message() {
    return `Daytona sandbox ${this.sandboxId} failed and is protected from deletion; delete it yourself or lift the protection`;
  }
}

/** Stopping or pausing requires a persistent sandbox (`persistent: true`). */
export class NonPersistentStateUnsupported extends Data.TaggedError(
  "Daytona.NonPersistentStateUnsupported",
)<{
  readonly state: SandboxRunState;
}> {
  override get message() {
    return `Daytona.Sandbox cannot enter state "${this.state}" when \`persistent\` is false. Set \`persistent: true\` to stop or pause a sandbox.`;
  }
}

/** The server omitted the revision `ETag` required for an `If-Match` update. */
export class MissingRevisionETag extends Data.TaggedError("Daytona.MissingRevisionETag")<{
  readonly sandboxId: string;
  readonly target: "networkPolicy" | "secrets";
}> {
  override get message() {
    return `Sandbox ${this.sandboxId} did not return an ETag when reading ${this.target}; cannot perform an If-Match update safely.`;
  }
}

/** Props not supported by Daytona's `POST /sandboxes/from-snapshot` were combined with `snapshot`. */
export class SnapshotRestoreUnsupportedProps extends Data.TaggedError(
  "Daytona.SnapshotRestoreUnsupportedProps",
)<{
  readonly props: ReadonlyArray<string>;
}> {
  override get message() {
    return `Restoring a Daytona sandbox from a snapshot does not accept ${this.props.join(", ")}. Remove those props or boot from an \`image\` instead.`;
  }
}

/** A `gpu` sandbox boots only from an image; Daytona has no default GPU image. */
export class GpuSandboxImageRequired extends Data.TaggedError("Daytona.GpuSandboxImageRequired")<{
  readonly sandboxName: string;
}> {
  override get message() {
    return `Daytona sandbox ${this.sandboxName}: a \`class: "gpu"\` sandbox needs an \`image\` (a Daytona.Image or image name); Daytona has no default GPU image`;
  }
}

/** A port declared in `Sandbox.ports` is already exposed by another owner (a runtime host that opened it through the sandbox handle). */
export class PortAlreadyExposed extends Data.TaggedError("Daytona.PortAlreadyExposed")<{
  readonly sandboxId: string;
  readonly port: number;
}> {
  override get message() {
    return `Port ${this.port} on sandbox ${this.sandboxId} is already exposed outside this Sandbox's \`ports\` prop (for example by a host through the sandbox handle). Manage each port in only one place.`;
  }
}

export type SandboxInfo = sandboxes.Sandbox;

const toSandboxAttributes = (
  s: SandboxInfo | sandboxes.SandboxListItem,
  extras?: {
    readonly previewUrls?: Record<number, string>;
    readonly managedPorts?: number[];
    readonly url?: string | undefined;
    readonly program?: ProgramState | undefined;
    readonly derivedImage?: string | undefined;
    readonly mounts?: SandboxVolumeBinding[] | undefined;
    readonly createOnly?: Record<string, string | Redacted.Redacted<string>> | undefined;
  },
): SandboxAttributes => ({
  sandboxId: s.id,
  name: s.name,
  class: s.class,
  gpuCount: s.gpu_count ?? undefined,
  gpuType: s.gpu_type ?? undefined,
  kvm: s.kvm ?? undefined,
  status: s.status,
  regionId: s.region_id,
  cpu: s.cpu,
  coresMax: s.cores_max,
  memoryMib: s.memory_mib,
  diskMib: s.disk_mib,
  persistent: s.persistent ?? false,
  image: s.image?.name ?? s.image?.id ?? s.image_ref ?? undefined,
  imageId: s.image?.id ?? undefined,
  snapshot: s.snapshot?.name ?? s.snapshot?.id ?? undefined,
  snapshotId: s.snapshot?.id ?? undefined,
  reservationId: s.reservation_id ?? undefined,
  labels: userLabels(s.labels),
  toolboxProxyUrl: s.toolbox_proxy_url ?? undefined,
  previewUrls: extras?.previewUrls ?? {},
  managedPorts: extras?.managedPorts,
  url: extras?.url,
  program: extras?.program,
  derivedImage: extras?.derivedImage,
  mounts: extras?.mounts,
  createOnly: extras?.createOnly,
});

/** Order- and shape-insensitive identity of a mount list, for comparing with saved state. */
const mountKeys = (mounts: ReadonlyArray<SandboxVolumeBinding>) =>
  mounts
    .map((m) => JSON.stringify([m.volumeId, m.path, m.subpath ?? null, m.readOnly === true]))
    .sort();

const isPlainObject = (v: unknown): v is Record<string, any> =>
  typeof v === "object" &&
  v !== null &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** A reused sandbox's mounts differ from the desired ones; mounts are fixed at create. */
export class SandboxMountsChanged extends Data.TaggedError("Daytona.SandboxMountsChanged")<{
  readonly sandboxId: string;
}> {
  override get message() {
    return `Daytona sandbox ${this.sandboxId} mounts a volume that changed or was replaced. Mounts are fixed at create, so replacing a mounted volume takes two deploys: this one replaced the volume, and the next deploy replaces the sandbox`;
  }
}

/**
 * A reused sandbox's create-only props (e.g. `env` fed by a resource this
 * deploy replaced) differ from those it was created with. Failing keeps the
 * deploy from deleting what the running sandbox still uses; the next deploy
 * replaces the sandbox.
 */
export class SandboxCreateOnlyPropsChanged extends Data.TaggedError(
  "Daytona.SandboxCreateOnlyPropsChanged",
)<{
  readonly sandboxId: string;
  readonly props: ReadonlyArray<string>;
}> {
  override get message() {
    return `Daytona sandbox ${this.sandboxId}: ${this.props.join(", ")} changed during this deploy, but these props are fixed at create; deploy again to replace the sandbox`;
  }
}

const validateSnapshotProps = (
  props: SandboxProps,
  totalMountsCount = props.mounts?.length ?? 0,
): Effect.Effect<void, SnapshotRestoreUnsupportedProps> => {
  if (props.snapshot === undefined) return Effect.void;
  const bad: string[] = [];
  if (props.image !== undefined) bad.push("image");
  if (props.class === "macos" || props.class === "gpu") bad.push("class");
  if (props.gpu !== undefined) bad.push("gpu");
  if (props.gpuType !== undefined) bad.push("gpuType");
  if (props.kvm !== undefined) bad.push("kvm");
  if (props.reservation !== undefined) bad.push("reservation");
  if (props.autoRenew !== undefined) bad.push("autoRenew");
  if (props.persistent !== undefined) bad.push("persistent");
  if (props.cpu !== undefined) bad.push("cpu");
  if (props.coresMax !== undefined) bad.push("coresMax");
  if (props.memoryMib !== undefined) bad.push("memoryMib");
  if (props.memoryMaxMib !== undefined) bad.push("memoryMaxMib");
  if (props.diskMib !== undefined) bad.push("diskMib");
  if (props.diskMaxMib !== undefined) bad.push("diskMaxMib");
  if (props.cpuArch !== undefined) bad.push("cpuArch");
  if (props.cpuType !== undefined) bad.push("cpuType");
  if (props.desktop !== undefined) bad.push("desktop");
  if (props.user !== undefined) bad.push("user");
  if (props.spot !== undefined) bad.push("spot");
  if (totalMountsCount > 0) bad.push("mounts");
  if (props.main === undefined && props.env !== undefined) bad.push("env");
  return bad.length > 0
    ? Effect.fail(new SnapshotRestoreUnsupportedProps({ props: bad }))
    : Effect.void;
};

const activeBindings = (bindings: ReadonlyArray<ResourceBinding<SandboxBinding>>) =>
  bindings.filter(
    (binding: ResourceBinding<SandboxBinding> & { action?: string }) => binding.action !== "delete",
  );

const allMounts = (
  props: SandboxProps | undefined,
  bindings: ReadonlyArray<ResourceBinding<SandboxBinding>> | ReadonlyArray<unknown>,
): SandboxVolumeBinding[] => {
  const declared = (props?.mounts ?? []).map((m): SandboxVolumeBinding => ({
    volumeId: resolveVolumeKey(m.volume),
    path: m.path,
    subpath: m.subpath,
    readOnly: m.readOnly,
  }));
  const bound = activeBindings(bindings as ReadonlyArray<ResourceBinding<SandboxBinding>>)
    .flatMap((b) => (b.data?.mounts ?? []).filter((m) => !isMountCapability(m)))
    .map((m) => m as SandboxVolumeBinding)
    .map((m) => ({
      ...m,
      volumeId: typeof m.volumeId === "string" ? m.volumeId : "(unresolved)",
    }));
  const seen = new Set<string>();
  return [...declared, ...bound]
    .filter((m) => {
      const key = `${m.volumeId}:${m.path}:${m.subpath ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.path.localeCompare(b.path));
};

const bindingEnv = (bindings: ReadonlyArray<ResourceBinding<SandboxBinding>>) =>
  activeBindings(bindings).reduce<Record<string, any>>(
    (acc, binding) => ({ ...acc, ...binding.data?.env }),
    {},
  );

const isGone = (s: { readonly status: string }) =>
  s.status === "deleted" || s.status === "deleting" || s.status === "lost";

const getSandbox = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) => (isGone(s) ? undefined : s)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** Find a live sandbox by exact name via `searchSandboxes`, then fetch its full record. */
const findSandboxByName = (name: string) =>
  sandboxes.searchSandboxes.items({ name_prefix: name }).pipe(
    Stream.filter((s) => !isGone(s) && s.name === name),
    Stream.runHead,
    Effect.flatMap((opt) => (opt._tag === "Some" ? getSandbox(opt.value.id) : Effect.undefined)),
  );

const waitForSandbox = (sandboxId: string, want: SandboxRunState = "running") =>
  waitForStatus({
    kind: "sandbox",
    id: sandboxId,
    observe: sandboxes.getSandbox({ sandbox_id: sandboxId, wait_exact: want, timeout_ms: 30_000 }),
    want: [want],
    fail: ["failed", "lost", "deleted"],
    reason: (s) => s.error,
    budget: "10 minutes",
  });

/** Converge a sandbox to its desired run state (`running`, `stopped`, or `paused`). */
const syncRunState = Effect.fn(function* (current: SandboxInfo, want: SandboxRunState) {
  const id = current.id;
  let status = current.status;
  if (!["running", "stopped", "paused", "failed", "lost", "deleted"].includes(status)) {
    const settled = yield* waitForStatus({
      kind: "sandbox",
      id,
      // `wait` long-polls until `running` or a terminal state (`stopped`, `paused`).
      observe: sandboxes.getSandbox({ sandbox_id: id, wait: "running", timeout_ms: 30_000 }),
      want: ["running", "stopped", "paused"],
      fail: ["failed", "lost", "deleted"],
      reason: (s) => s.error,
      budget: "10 minutes",
    });
    status = settled.status;
    if (status === want) return settled;
  }
  if (status === want) return current;
  if (want === "running") {
    if (status === "paused") {
      yield* sandboxes.resumeSandbox({ sandbox_id: id });
    } else {
      yield* sandboxes.startSandbox({ sandbox_id: id });
    }
    return yield* waitForSandbox(id, "running");
  }
  if (want === "paused") {
    if (status === "stopped") {
      yield* sandboxes.startSandbox({ sandbox_id: id });
      yield* waitForSandbox(id, "running");
    }
    yield* sandboxes.pauseSandbox({ sandbox_id: id });
    return yield* waitForSandbox(id, "paused");
  }
  // want === "stopped"
  if (status === "paused") {
    yield* sandboxes.resumeSandbox({ sandbox_id: id });
    yield* waitForSandbox(id, "running");
  }
  yield* sandboxes.stopSandbox({ sandbox_id: id });
  return yield* waitForSandbox(id, "stopped");
});

const deleteSandboxById = Effect.fn(function* (
  sandboxId: string,
  options?: { readonly stopFirst?: boolean },
) {
  if (options?.stopFirst) {
    // Daytona can leave a mounted volume attached if a running or stopping
    // persistent sandbox is deleted directly; wait for it to reach `stopped`
    // first so its volumes detach cleanly.
    const current = yield* sandboxes
      .getSandbox({ sandbox_id: sandboxId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
    if (
      current !== undefined &&
      (current.status === "running" || current.status === "stopping") &&
      current.persistent
    ) {
      if (current.status === "running") {
        yield* sandboxes.stopSandbox({ sandbox_id: sandboxId }).pipe(
          Effect.catchTags({
            Conflict: () => Effect.void,
            NotFound: () => Effect.void,
          }),
        );
      }
      yield* waitForStatus({
        kind: "sandbox",
        id: sandboxId,
        observe: sandboxes.getSandbox({
          sandbox_id: sandboxId,
          wait: "stopped",
          timeout_ms: 30_000,
        }),
        want: ["stopped", "deleted", "lost", "failed"],
        fail: [],
        budget: "1 minute",
      }).pipe(Effect.catchTag("NotFound", () => Effect.void));
    }
  }
  yield* sandboxes.deleteSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.catchTag("NotFound", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "DeleteLockTimeout" || e._tag === "Conflict",
      schedule: Schedule.spaced("5 seconds"),
      times: 10,
    }),
  );
  // Poll raw `getSandbox` (not `isGone`-filtered) so `deleting` does not exit early before the name is released.
  yield* waitUntilGone(
    "sandbox",
    sandboxId,
    sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
      Effect.map((s) => s.status !== "deleted" && s.status !== "lost"),
      Effect.catchTag("NotFound", () => Effect.succeed(false)),
    ),
    "5 minutes",
  );
});

const normalizeProxyUrl = (raw: string): string => {
  try {
    const parsed = new URL(raw);
    const port =
      parsed.port ||
      (parsed.protocol === "https:" ? "443" : parsed.protocol === "http:" ? "80" : "");
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${port ? `:${port}` : ""}`;
  } catch {
    return raw;
  }
};

const unwrapSecretName = (
  value: string | Redacted.Redacted<string> | null | undefined,
): string | undefined => (value == null ? undefined : reveal(value));

/** Sync sandbox network policy using ETag optimistic concurrency. */
const syncNetworkPolicy = Effect.fn(function* (
  sandboxId: string,
  desired: SandboxNetworkPolicy | undefined,
) {
  const desiredReq = toNetworkPolicyRequest(desired);
  yield* Effect.gen(function* () {
    const current = yield* sandboxes.getSandboxNetworkPolicy({ sandbox_id: sandboxId });
    const observed = current.desired;
    const isOpenDesired =
      desiredReq === undefined ||
      (!(desiredReq.block_all ?? desiredReq.allow_domains != null) &&
        (desiredReq.allow_cidrs?.length ?? 0) === 0 &&
        desiredReq.allow_domains == null &&
        desiredReq.outbound_proxy == null);
    const isOpenObserved =
      observed == null ||
      (!observed.block_all &&
        (observed.allow_cidrs?.length ?? 0) === 0 &&
        observed.allow_domains == null &&
        observed.outbound_proxy == null);
    if (isOpenDesired && isOpenObserved) return;
    const desiredProxyUrl = desiredReq?.outbound_proxy?.url
      ? normalizeProxyUrl(desiredReq.outbound_proxy.url)
      : undefined;
    const observedProxyUrl = observed?.outbound_proxy?.url
      ? normalizeProxyUrl(observed.outbound_proxy.url)
      : undefined;
    const same =
      !isOpenDesired &&
      !isOpenObserved &&
      (desiredReq.block_all ?? desiredReq.allow_domains != null) === observed.block_all &&
      deepEqual(desiredReq.allow_cidrs ?? [], observed.allow_cidrs ?? []) &&
      deepEqual(desiredReq.allow_domains ?? null, observed.allow_domains ?? null) &&
      desiredProxyUrl === observedProxyUrl &&
      unwrapSecretName(desiredReq.outbound_proxy?.credentials_secret) ===
        unwrapSecretName(observed.outbound_proxy?.credentials_secret);
    if (same) return;
    if (current.eTag === undefined) {
      return yield* new MissingRevisionETag({ sandboxId, target: "networkPolicy" });
    }
    yield* sandboxes.setSandboxNetworkPolicy({
      sandbox_id: sandboxId,
      ifMatch: current.eTag,
      body: isOpenDesired ? { block_all: false, allow_cidrs: [], allow_domains: null } : desiredReq,
    });
  }).pipe(
    Effect.retry({
      while: (e) =>
        e._tag === "StaleNetworkPolicyRevision" || e._tag === "NetworkPolicyTransitionInProgress",
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
  );
});

/** Sync sandbox secrets using ETag optimistic concurrency. */
const syncSecrets = Effect.fn(function* (
  sandboxId: string,
  desired: Record<string, Ref<SandboxSecretRef>> | undefined,
) {
  const desiredList = toSecretAttachments(desired);
  yield* Effect.gen(function* () {
    const current = yield* sandboxes.getSandboxSecrets({ sandbox_id: sandboxId });
    const currentPairs = (current.bindings ?? [])
      .map((b) => ({ name: b.name, env: b.env }))
      .sort((a, b) => a.env.localeCompare(b.env));
    const desiredPairs = desiredList.map((b) =>
      typeof b === "string" ? { name: b, env: b } : { name: b.name, env: b.env ?? b.name },
    );
    if (deepEqual(currentPairs, desiredPairs)) return;
    if (current.eTag === undefined) {
      return yield* new MissingRevisionETag({ sandboxId, target: "secrets" });
    }
    yield* sandboxes.setSandboxSecrets({
      sandbox_id: sandboxId,
      ifMatch: current.eTag,
      secrets: desiredList,
    });
  }).pipe(
    Effect.retry({
      while: (e) => e._tag === "StaleSecretsRevision" || e._tag === "SecretsTransitionInProgress",
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
  );
});

/**
 * Verify that none of the ports this `Sandbox` wants to manage on an update
 * (`news.ports` and `programPort`) are already exposed outside this resource
 * (for example by a host through the sandbox handle). Run before
 * `deployProgram` or `syncPorts` so collisions fail with zero mutations.
 */
const preflightPorts = Effect.fn(function* (
  sandboxId: string,
  portsToClaim: ReadonlyArray<number>,
  previousManagedPorts: ReadonlyArray<number> | undefined,
  previousProgramPort: number | undefined,
  claimedLabel: string | undefined,
) {
  if (portsToClaim.length === 0) return;
  const existing = yield* previews.listSandboxPorts
    .items({ sandbox_id: sandboxId })
    .pipe(Stream.runCollect);
  const existingPorts = new Set(Array.from(existing).map((p) => p.port));
  // Ports in state, plus ports an earlier reconcile claimed on the sandbox
  // before exposing them, in case it failed before saving state.
  const previousOwned = new Set([
    ...(previousManagedPorts ?? []),
    ...parsePortsLabel(claimedLabel),
  ]);
  if (previousProgramPort !== undefined) previousOwned.add(previousProgramPort);
  for (const port of portsToClaim) {
    if (existingPorts.has(port) && !previousOwned.has(port)) {
      return yield* new PortAlreadyExposed({ sandboxId, port });
    }
  }
});

/**
 * Sync preview ports declared on this `Sandbox`'s `ports` prop and return the
 * port → URL map plus the list of ports managed by this resource. Ports a host
 * opened at runtime are left intact.
 */
const syncPorts = Effect.fn(function* (
  sandboxId: string,
  declaredPorts: ReadonlyArray<SandboxPortExposure> | undefined,
  previousManagedPorts: ReadonlyArray<number> | undefined,
  options?: {
    readonly programPort?: number;
    readonly previousProgramPort?: number;
  },
) {
  const programPort = options?.programPort;
  const previousProgramPort = options?.previousProgramPort;
  const existing = yield* previews.listSandboxPorts
    .items({ sandbox_id: sandboxId })
    .pipe(Stream.runCollect);
  const existingMap = new Map(Array.from(existing).map((p) => [p.port, p]));
  const desiredMap = new Map<number, boolean>();
  for (const p of declaredPorts ?? []) {
    desiredMap.set(p.port, p.public ?? false);
  }
  const urls: Record<number, string> = {};
  for (const [port, isPublic] of desiredMap) {
    const cur = existingMap.get(port);
    if (cur !== undefined && cur.public === isPublic) {
      urls[port] = cur.url;
    } else {
      const updated = yield* previews.setSandboxPort({
        sandbox_id: sandboxId,
        port,
        public: isPublic,
      });
      urls[port] = updated.url;
    }
  }
  if (programPort !== undefined && urls[programPort] === undefined) {
    const programCur = existingMap.get(programPort);
    if (programCur !== undefined) urls[programPort] = programCur.url;
  }
  const portsToConsiderDeleting = new Set<number>(previousManagedPorts ?? []);
  if (previousProgramPort !== undefined && previousProgramPort !== programPort) {
    portsToConsiderDeleting.add(previousProgramPort);
  }
  for (const port of portsToConsiderDeleting) {
    if (desiredMap.has(port) || port === programPort) continue;
    if (!existingMap.has(port)) continue;
    yield* previews
      .deleteSandboxPort({ sandbox_id: sandboxId, port })
      .pipe(Effect.catchTag("NotFound", () => Effect.void));
  }
  const managedPorts = [...desiredMap.keys()].sort((a, b) => a - b);
  return { previewUrls: urls, managedPorts };
});

const bootedImageOf = (olds: SandboxProps | undefined, output: SandboxAttributes) => {
  if (output.derivedImage === undefined) return output.image;
  return resolveImageName(olds?.image);
};

/** The id a resolved image ref carries (a `Daytona.Image`), if any. */
const imageIdOf = (ref: Ref<SandboxImageRef> | undefined): string | undefined => {
  const val = ref === undefined ? undefined : resolved(ref);
  return typeof val === "object" && "imageId" in val && typeof val.imageId === "string"
    ? val.imageId
    : undefined;
};

/** The id a resolved snapshot ref carries (a `Daytona.Snapshot`), if any. */
const snapshotIdOf = (ref: Ref<SandboxSnapshotRef> | undefined): string | undefined => {
  const val = ref === undefined ? undefined : resolved(ref);
  return typeof val === "object" && "snapshotId" in val && typeof val.snapshotId === "string"
    ? val.snapshotId
    : undefined;
};

/** A boot source ref's name; a pending ref is kept as is, so it is skipped. */
const bootSourceName = <R>(ref: R | undefined, nameOf: (ref: R) => string | undefined): unknown =>
  ref === undefined ? undefined : !isResolved<unknown>(ref) ? ref : nameOf(ref);

/**
 * The create-only props Daytona fixes at create and doesn't report back.
 * `regionId` counts only when declared; `env` only without `main` (a
 * program's env is restarted in place).
 */
const createOnlyValues = (props: SandboxProps): Record<string, unknown> => ({
  ...(props.regionId !== undefined ? { regionId: props.regionId } : {}),
  // The boot source's name as declared (a derived image's base, not the derived
  // one), the same for a string and a ref. A computed ref can change it during
  // an upstream's in-place update, which diff doesn't see. (A same-name rebuild
  // is diff's id comparison.)
  image: bootSourceName(props.image, resolveImageName),
  snapshot: bootSourceName(props.snapshot, resolveSnapshotName),
  memoryMaxMib: props.memoryMaxMib,
  diskMaxMib: props.diskMaxMib,
  cpuArch: props.cpuArch,
  cpuType: props.cpuType,
  desktop: props.desktop,
  user: props.user,
  ...(props.main === undefined ? { env: props.env ?? {} } : {}),
  spot: props.spot ?? false,
  autoRenew: props.autoRenew,
  gpu: props.class === "gpu" ? (props.gpu ?? 1) : undefined,
  gpuType: props.gpuType,
  kvm: props.kvm ?? false,
});

/** A value with its `Redacted`s opened, so a changed secret hashes differently. */
const unredacted = (value: unknown): unknown =>
  Redacted.isRedacted(value)
    ? { redacted: value.pipe(Redacted.value, unredacted) }
    : Array.isArray(value)
      ? value.map(unredacted)
      : isPlainObject(value)
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unredacted(v)]))
        : value;

const createOnlyHash = (value: unknown) => sha256Object({ value: unredacted(value) });

/**
 * The `createOnly` attribute: each create-only prop's hash. The `env` digest
 * is `Redacted`: unsalted, it would let anyone holding state check a guess at
 * a low-entropy secret.
 */
const createOnlyFingerprint = (props: SandboxProps) =>
  Effect.forEach(Object.entries(createOnlyValues(props)), ([key, value]) =>
    Effect.map(
      createOnlyHash(value),
      (hash) => [key, key === "env" ? Redacted.make(hash) : hash] as const,
    ),
  ).pipe(Effect.map((entries) => Object.fromEntries(entries)));

/**
 * Create-only props whose desired value differs from the `baseline`
 * fingerprint. Without a baseline (an adopted sandbox) nothing is known to
 * differ. An undeclared `regionId` in the baseline falls back to the live
 * region (a leaf when a group such as `earth` was asked for); a prop the
 * baseline lacks is skipped. A pending value is skipped, so reconcile checks
 * again once it resolves.
 */
const changedCreateOnlyProps = Effect.fn(function* (
  props: SandboxProps,
  baseline: Record<string, string | Redacted.Redacted<string>> | undefined,
  liveRegionId: string,
) {
  const changed: string[] = [];
  if (baseline === undefined) return changed;
  for (const [key, value] of Object.entries(createOnlyValues(props))) {
    if (!isResolved<unknown>(value)) continue;
    const saved = baseline[key];
    const was =
      key === "regionId" && saved === undefined
        ? yield* createOnlyHash(liveRegionId)
        : saved === undefined || typeof saved === "string"
          ? saved
          : Redacted.value(saved);
    if (was !== undefined && (yield* createOnlyHash(value)) !== was) changed.push(key);
  }
  return changed;
});

export const SandboxProvider = () =>
  Provider.effect(
    Sandbox,
    Effect.gen(function* () {
      const stack = yield* Stack;
      const alchemyEnv = {
        ALCHEMY_STACK_NAME: stack.name,
        ALCHEMY_STAGE: stack.stage,
        ALCHEMY_PHASE: "runtime",
        HOST: "0.0.0.0",
      };
      return {
        stables: ["sandboxId", "class", "regionId", "toolboxProxyUrl"],
        list: Effect.fn(function* () {
          const all = yield* sandboxes.searchSandboxes.items({}).pipe(Stream.runCollect);
          return Array.from(all)
            .filter(
              (s) =>
                !isGone(s) &&
                Object.keys(s.labels ?? {}).some((k) => k.startsWith(ALCHEMY_LABEL_PREFIX)),
            )
            .map((s) => toSandboxAttributes(s));
        }),
        diff: Effect.fn(function* ({ id, olds, news, output, oldBindings, newBindings }) {
          const props = news as SandboxProps;
          const known = isResolved;
          if (props.snapshot !== undefined && known<Ref<SandboxSnapshotRef>>(props.snapshot)) {
            yield* validateSnapshotProps(props);
          }
          if (known(props.state) && known(props.persistent) && props.snapshot === undefined) {
            const desiredState: SandboxRunState = props.state ?? "running";
            if (desiredState !== "running" && !(props.persistent ?? false)) {
              return yield* new NonPersistentStateUnsupported({ state: desiredState });
            }
          }
          if (output === undefined) return undefined;
          const name = known(props.name)
            ? yield* resolveName(id, props.name, props.name === undefined ? output.name : undefined)
            : output.name;
          const classChanged = known(props.class) && (props.class ?? "linux") !== output.class;
          const image =
            props.image !== undefined && known<Ref<SandboxImageRef>>(props.image)
              ? resolveImageName(props.image)
              : undefined;
          const snapshot =
            props.snapshot !== undefined && known<Ref<SandboxSnapshotRef>>(props.snapshot)
              ? resolveSnapshotName(props.snapshot)
              : undefined;
          const isSnapshotSandbox = props.snapshot !== undefined;
          // A pending direct image or snapshot ref on an existing sandbox means the
          // upstream is being created or replaced (e.g. an Image rebuilt under the
          // same name). Boot sources are fixed at create. A computed ref pending
          // through an in-place update doesn't count.
          const bootSourcePending = parentPending(props.image) || parentPending(props.snapshot);
          // An image or snapshot rebuilt under the same name has a new id (e.g.
          // after a deploy failed between rebuilding it and replacing the sandbox).
          const imageId = image !== undefined ? imageIdOf(props.image) : undefined;
          const bootedImageId =
            output.derivedImage === undefined ? output.imageId : imageIdOf(olds?.image);
          const imageChanged =
            image !== undefined &&
            ((image !== bootedImageOf(olds, output) &&
              (output.derivedImage !== undefined || image !== output.imageId)) ||
              (imageId !== undefined && bootedImageId !== undefined && imageId !== bootedImageId));
          const snapshotId = snapshot !== undefined ? snapshotIdOf(props.snapshot) : undefined;
          const snapshotChanged =
            snapshot !== undefined &&
            ((snapshot !== output.snapshot && snapshot !== output.snapshotId) ||
              (snapshotId !== undefined &&
                output.snapshotId !== undefined &&
                snapshotId !== output.snapshotId));
          const reservation =
            props.reservation !== undefined && known(props.reservation)
              ? props.reservation
              : undefined;
          const reservationChanged =
            reservation !== undefined &&
            !(
              reservation === "new" &&
              olds?.reservation === "new" &&
              output.reservationId !== undefined
            ) &&
            reservation !== output.reservationId;
          // Judge create-only props by the fingerprint saved at create (an
          // adopted sandbox has none yet: nothing is known to differ).
          const createOnlyChanged =
            (yield* changedCreateOnlyProps(props, output.createOnly, output.regionId)).length > 0;
          // Judge mounts by their own payload, so an unrelated binding still
          // waiting on an upstream output can't hide a mount change.
          const mountsResolved =
            known(props.mounts) &&
            (Array.isArray(newBindings)
              ? (newBindings as ReadonlyArray<{ data?: { mounts?: unknown } } | undefined>).every(
                  // A binding or payload that isn't plain data yet (an Output,
                  // a Config) may still hold mounts: unresolved, not "none".
                  (b) =>
                    isPlainObject(b) &&
                    (b.data === undefined ||
                      (isPlainObject(b.data) &&
                        (b.data.mounts === undefined || known(b.data.mounts)))),
                )
              : newBindings === undefined);
          // A pending direct volume ref in props means the volume is being created
          // or replaced. Mounts are fixed at create. (A computed mount ref, and
          // binding mounts, which a binding cycle's first pass always sees
          // unresolved, aren't counted: reconcile's SandboxMountsChanged catches
          // a real change.)
          const mountsPending = parentPending(props.mounts);
          // Compare with what the sandbox actually mounts (saved at create) when
          // known: after a mounted volume is replaced, the old bindings already
          // carry the new id while the sandbox still mounts the old one.
          const desiredMounts = mountsResolved
            ? allMounts(props, Array.isArray(newBindings) ? newBindings : [])
            : undefined;
          const mountsChanged =
            desiredMounts !== undefined &&
            (output.mounts !== undefined
              ? !deepEqual(mountKeys(desiredMounts), mountKeys(output.mounts))
              : olds !== undefined &&
                !deepEqual(desiredMounts, allMounts(olds, oldBindings ?? [])));
          const replace =
            name !== output.name ||
            classChanged ||
            imageChanged ||
            (olds !== undefined && olds.image !== undefined && props.image === undefined) ||
            snapshotChanged ||
            (olds !== undefined && olds.snapshot !== undefined && props.snapshot === undefined) ||
            (!isSnapshotSandbox &&
              known(props.cpu) &&
              props.cpu !== undefined &&
              props.cpu !== output.cpu) ||
            (!isSnapshotSandbox &&
              known(props.coresMax) &&
              props.coresMax !== undefined &&
              props.coresMax !== output.coresMax) ||
            (!isSnapshotSandbox &&
              known(props.memoryMib) &&
              props.memoryMib !== undefined &&
              props.memoryMib !== output.memoryMib) ||
            (!isSnapshotSandbox &&
              known(props.diskMib) &&
              props.diskMib !== undefined &&
              props.diskMib !== output.diskMib) ||
            (olds !== undefined && (props.main === undefined) !== (olds.main === undefined)) ||
            (!isSnapshotSandbox &&
              known(props.persistent) &&
              (props.persistent ?? false) !== (output.persistent ?? false)) ||
            createOnlyChanged ||
            reservationChanged ||
            mountsChanged;
          const caps = capabilitiesOf(
            activeBindings(
              (Array.isArray(newBindings) ? newBindings : []) as ReadonlyArray<
                ResourceBinding<SandboxBinding>
              >,
            ),
          );
          yield* checkSupport(caps);
          const installChanged =
            olds !== undefined &&
            !deepEqual(
              installLinesOf(caps),
              installLinesOf(capabilitiesOf(activeBindings(oldBindings ?? []))),
            );
          // A sandbox that failed, was lost, or is gone never comes back. Plan it as
          // a replacement so dependents pick up the new sandbox id, not the dead one.
          const liveStatus = yield* sandboxes.getSandbox({ sandbox_id: output.sandboxId }).pipe(
            Effect.map((s) => s.status),
            Effect.catchTag("NotFound", () => Effect.undefined),
          );
          // Also gone: Daytona deletes a sandbox itself on `onIdleTimeout: "delete"`.
          const dead =
            liveStatus === undefined ||
            liveStatus === "failed" ||
            liveStatus === "lost" ||
            liveStatus === "deleted" ||
            liveStatus === "deleting";
          if (replace || installChanged || dead || mountsPending || bootSourcePending) {
            // A generated name gets a fresh physical name per generation, so the
            // replacement can be created first and the old one deleted after its
            // dependents move (Daytona refuses to delete an image a sandbox uses).
            // Only a user-chosen name that stays the same must delete first.
            return {
              action: "replace",
              deleteFirst: dead || (props.name !== undefined && name === output.name),
            } as const;
          }
          // A declared run state the sandbox drifted from (e.g. started out of band).
          if (known(props.state) && props.state !== undefined && liveStatus !== props.state) {
            return { action: "update" } as const;
          }
          if (typeof props.main === "string") {
            const { hash } = yield* bundleProgram({ ...props, main: props.main });
            if (output.program === undefined || hash !== output.program.codeHash) {
              return { action: "update" } as const;
            }
            if (
              (props.state ?? "running") === "running" &&
              !(yield* isProgramRunning(output.sandboxId, output.toolboxProxyUrl, output.program))
            ) {
              return { action: "update" } as const;
            }
          }
        }),
        lookup: Effect.fn(function* ({ id }) {
          const found = yield* getSandbox(id);
          return found === undefined ? undefined : toSandboxAttributes(found);
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          const name = yield* resolveName(id, olds?.name, output?.name);
          const byId = output ? yield* getSandbox(output.sandboxId) : undefined;
          const found = byId ?? (yield* findSandboxByName(name));
          if (found === undefined) return undefined;
          const isSameId = output !== undefined && found.id === output.sandboxId;
          const attrs = toSandboxAttributes(found, {
            previewUrls: isSameId ? output.previewUrls : undefined,
            managedPorts: isSameId ? output.managedPorts : undefined,
            url: isSameId ? output.url : undefined,
            program: isSameId ? output.program : undefined,
            derivedImage: isSameId ? output.derivedImage : undefined,
            mounts: isSameId ? output.mounts : undefined,
            createOnly: isSameId ? output.createOnly : undefined,
          });
          return (yield* hasAlchemyLabels(id, found.labels))
            ? attrs
            : unownedUnlessPrevious(attrs, previous, "sandboxId");
        }),
        reconcile: Effect.fn(function* ({
          id,
          instanceId,
          olds,
          news,
          output,
          bindings,
          session,
          protected: isProtected,
        }) {
          const mounts = allMounts(news, bindings);
          for (const m of mounts) {
            const paths = mounts.filter((o) => o.volumeId === m.volumeId).map((o) => o.path);
            if (paths.length > 1) {
              return yield* new VolumeMountedTwice({ volume: m.volumeId, paths });
            }
          }
          yield* validateSnapshotProps(news, mounts.length);
          // A program serves until stopped: unless told otherwise, give it the
          // longest timeout the organization allows instead of the 300 s default.
          const programTimeoutSeconds =
            news.main !== undefined && news.lifecyclePolicy?.timeout === undefined
              ? yield* maxSandboxTimeoutSeconds
              : undefined;
          const wantState: SandboxRunState = news.state ?? "running";
          if (
            news.snapshot === undefined &&
            wantState !== "running" &&
            !(news.persistent ?? false)
          ) {
            return yield* new NonPersistentStateUnsupported({ state: wantState });
          }
          const name = yield* resolveName(id, news.name, output?.name);
          const internalLabels = yield* createInternalLabels(id);
          const labels = { ...userLabels(news.labels ?? {}), ...internalLabels };
          const programPort = news.main !== undefined ? (news.port ?? DEFAULT_PORT) : undefined;
          const desiredPorts = [
            ...(news.ports?.map((p) => p.port) ?? []),
            ...(programPort !== undefined ? [programPort] : []),
          ];
          // Labels with the ports label claiming `ports` (see the label sync below).
          const labelsClaiming = (ports: ReadonlyArray<number>) => {
            const sorted = [...new Set(ports)].sort((a, b) => a - b);
            return sorted.length > 0 ? { ...labels, [PORTS_LABEL]: sorted.join(",") } : labels;
          };
          const caps = capabilitiesOf(activeBindings(bindings));
          yield* checkSupport(caps);

          // Observe — reuse by saved/adopted ID, or by name only if carrying our Alchemy labels.
          const byId = output ? yield* getSandbox(output.sandboxId) : undefined;
          const byName = byId === undefined ? yield* findSandboxByName(name) : undefined;
          let current =
            byId ??
            (byName !== undefined && (yield* hasAlchemyLabels(id, byName.labels))
              ? byName
              : undefined);
          let derivedImage = output?.derivedImage;
          let createIdempotencyKey = `${instanceId}:${output?.sandboxId ?? "new"}`;
          // A sandbox of ours that failed to provision never recovers: delete
          // it and create afresh under a new idempotency key, so Daytona can't
          // hand back the failed one.
          if (current?.status === "failed") {
            if (isProtected) return yield* new ProtectedSandboxFailed({ sandboxId: current.id });
            yield* deleteSandboxById(current.id);
            createIdempotencyKey = `${instanceId}:${current.id}`;
            current = undefined;
          }
          // Mounts are fixed at create: never report a reused sandbox as converged
          // while it still mounts something else (e.g. a since-replaced volume).
          const reused = current !== undefined && current.id === output?.sandboxId;
          if (
            reused &&
            output?.mounts !== undefined &&
            !deepEqual(mountKeys(mounts), mountKeys(output.mounts))
          ) {
            return yield* new SandboxMountsChanged({ sandboxId: output.sandboxId });
          }
          // Likewise create-only props, which were still pending when diff kept
          // the sandbox. They're judged against the fingerprint saved at create,
          // never `olds`, so the next deploy's diff sees the change and replaces.
          if (reused && current !== undefined && output?.createOnly !== undefined) {
            const changed = yield* changedCreateOnlyProps(
              news,
              output.createOnly,
              current.region_id,
            );
            if (changed.length > 0) {
              return yield* new SandboxCreateOnlyPropsChanged({
                sandboxId: current.id,
                props: changed,
              });
            }
          }
          // An adopted sandbox has no fingerprint yet; it is assumed to match `news`.
          const createOnly =
            reused && output?.createOnly !== undefined
              ? output.createOnly
              : yield* createOnlyFingerprint(news);

          const recoverConflict = <E>(err: E) =>
            findSandboxByName(name).pipe(
              Effect.flatMap((found) =>
                found === undefined
                  ? Effect.fail(err)
                  : hasAlchemyLabels(id, found.labels).pipe(
                      Effect.flatMap((owned) => (owned ? Effect.succeed(found) : Effect.fail(err))),
                    ),
              ),
            );

          // Ensure
          if (current === undefined) {
            const baseImage = resolveImageName(news.image);
            const builtDerived =
              caps.length > 0
                ? yield* ensureDerivedImage({
                    sandboxName: name,
                    instanceId,
                    image: baseImage,
                    regionId: news.regionId,
                    labels: internalLabels,
                    caps,
                    note: session.note,
                  })
                : undefined;
            derivedImage = builtDerived?.id;
            const effectiveImage = builtDerived?.name ?? baseImage;
            // A derived image is built in one region (inside `regionId` when
            // it names a group); a sandbox created elsewhere would wait on
            // Daytona copying the image there ("uploading, not ready").
            const createRegionId = builtDerived?.regionId ?? news.regionId;
            const volumesReq =
              mounts.length > 0
                ? mounts.map((m) => ({
                    volume: m.volumeId,
                    mount_path: m.path,
                    subpath: m.subpath,
                    read_only: m.readOnly,
                  }))
                : undefined;
            const lifecycleReq = toLifecyclePolicyRequest(
              news.lifecyclePolicy,
              news.main !== undefined,
              programTimeoutSeconds,
            );
            const networkReq = toNetworkPolicyRequest(news.networkPolicy);
            const secretsReq = news.secrets ? toSecretAttachments(news.secrets) : undefined;
            const portsReq = news.ports?.map((p) => ({ port: p.port, proto: "tcp" }));

            const snapshotName = resolveSnapshotName(news.snapshot);
            if (snapshotName !== undefined) {
              yield* session.note(`Restoring sandbox ${name} from snapshot ${snapshotName}...`);
              const created = yield* sandboxes
                .createSandboxFromSnapshot({
                  idempotency_key: createIdempotencyKey,
                  snapshot: snapshotName,
                  name,
                  labels: labelsClaiming(desiredPorts),
                  lifecycle_policy: lifecycleReq,
                  ports: portsReq,
                  region_id: news.regionId,
                  wait_seconds: 30,
                })
                .pipe(
                  Effect.flatMap((op) => waitForSandbox(op.id, "running")),
                  Effect.catchTag("Conflict", recoverConflict),
                );
              current = created;
            } else if (news.class === "gpu") {
              yield* session.note(`Creating GPU sandbox ${name}...`);
              if (effectiveImage === undefined) {
                return yield* new GpuSandboxImageRequired({ sandboxName: name });
              }
              const created = yield* sandboxes
                .createGpuSandbox({
                  idempotency_key: createIdempotencyKey,
                  name,
                  image: effectiveImage,
                  gpu: news.gpu ?? 1,
                  gpu_type: news.gpuType,
                  cpu: news.cpu,
                  cores_max: news.coresMax,
                  memory_mib: news.memoryMib,
                  memory_max_mib: news.memoryMaxMib,
                  disk_mib: news.diskMib,
                  disk_max_mib: news.diskMaxMib,
                  user: news.user,
                  env: news.main === undefined ? news.env : undefined,
                  labels: labelsClaiming(desiredPorts),
                  lifecycle_policy: lifecycleReq,
                  network_policy: networkReq,
                  ports: portsReq,
                  region_id: createRegionId,
                  secrets: secretsReq,
                  volumes: volumesReq,
                  wait_seconds: 30,
                })
                .pipe(
                  Effect.flatMap((op) => waitForSandbox(op.id, "running")),
                  Effect.catchTag("Conflict", recoverConflict),
                );
              current = created;
            } else if (news.class === "macos") {
              yield* session.note(`Creating macOS sandbox ${name}...`);
              const created = yield* sandboxes
                .createMacosSandbox({
                  idempotency_key: createIdempotencyKey,
                  name,
                  image: effectiveImage ?? "base-macos",
                  cores: news.cpu,
                  memory_mib: news.memoryMib,
                  disk_mib: news.diskMib,
                  reservation: news.reservation,
                  auto_renew: news.autoRenew,
                  env: news.main === undefined ? news.env : undefined,
                  labels: labelsClaiming(desiredPorts),
                  lifecycle_policy: lifecycleReq,
                  network_policy: networkReq,
                  persistent: news.persistent,
                  ports: portsReq,
                  region_id: createRegionId,
                  secrets: secretsReq,
                  volumes: volumesReq,
                  wait_seconds: 30,
                })
                .pipe(
                  Effect.flatMap((op) => waitForSandbox(op.id, "running")),
                  Effect.catchTag("Conflict", recoverConflict),
                );
              current = created;
            } else {
              yield* session.note(`Creating sandbox ${name}...`);
              const created = yield* sandboxes
                .createSandbox({
                  idempotency_key: createIdempotencyKey,
                  name,
                  image: effectiveImage,
                  cpu: news.cpu,
                  cores_max: news.coresMax,
                  memory_mib: news.memoryMib,
                  memory_max_mib: news.memoryMaxMib,
                  disk_mib: news.diskMib,
                  disk_max_mib: news.diskMaxMib,
                  cpu_arch: news.cpuArch,
                  cpu_type: news.cpuType,
                  desktop: news.desktop,
                  user: news.user,
                  env: news.main === undefined ? news.env : undefined,
                  labels: labelsClaiming(desiredPorts),
                  lifecycle_policy: lifecycleReq,
                  network_policy: networkReq,
                  persistent: news.persistent,
                  ports: portsReq,
                  region_id: createRegionId,
                  secrets: secretsReq,
                  spot: news.spot,
                  kvm: news.kvm,
                  volumes: volumesReq,
                  wait_seconds: 30,
                })
                .pipe(
                  Effect.flatMap((op) => waitForSandbox(op.id, "running")),
                  Effect.catchTag("Conflict", recoverConflict),
                );
              current = created;
            }
          }

          // Recover owned derived image ID on crashed-create recovery or adoption.
          if (
            caps.length > 0 &&
            derivedImage === undefined &&
            current.image?.id &&
            current.image.name?.startsWith(derivedImagePrefix(name, instanceId))
          ) {
            derivedImage = current.image.id;
          }

          // Preflight port ownership on routine updates that reuse the saved sandbox
          // (`olds` and `output` set, same sandbox id) BEFORE ANY write (labels, network,
          // secrets, lifecycle, program, or ports), so a collision
          // with a port opened elsewhere fails with zero mutations while cold `--adopt`
          // and crashed-create recovery (`olds === undefined`) can still claim their ports.
          const previousManagedPorts = output?.managedPorts;
          const previousProgramPort = output?.program?.port;
          // A sandbox created in this reconcile (missing or failed one replaced)
          // carries only the ports we just asked for; there's nothing to preflight.
          const isRoutineUpdate =
            olds !== undefined && output !== undefined && current.id === output.sandboxId;
          if (isRoutineUpdate) {
            const portsToClaim = [
              ...(news.ports?.map((p) => p.port) ?? []),
              ...(programPort !== undefined ? [programPort] : []),
            ];
            yield* preflightPorts(
              current.id,
              portsToClaim,
              previousManagedPorts,
              previousProgramPort,
              current.labels?.[PORTS_LABEL] ?? undefined,
            );
          }

          // Sync — labels. The ports label claims the ports exposed below before
          // they are exposed, and keeps earlier claims until those ports are removed,
          // so a reconcile that fails midway leaves no exposed port unclaimed.
          const claimedBefore = parsePortsLabel(current.labels?.[PORTS_LABEL] ?? undefined);
          const claimingLabels = labelsClaiming([...desiredPorts, ...claimedBefore]);
          if (!deepEqual(definedLabels(current.labels), claimingLabels)) {
            yield* sandboxes.setSandboxLabels({ sandbox_id: current.id, labels: claimingLabels });
          }

          // Sync — network policy (only when declared or previously managed, so snapshot-restored
          // sandboxes keep inherited network policy when `networkPolicy` is omitted).
          if (news.networkPolicy !== undefined || olds?.networkPolicy !== undefined) {
            yield* syncNetworkPolicy(current.id, news.networkPolicy);
          }

          // Sync — secrets (only when declared or previously managed, so snapshot-restored
          // sandboxes keep inherited secrets and secret-free sandboxes don't require `read:secrets`).
          if (news.secrets !== undefined || olds?.secrets !== undefined) {
            yield* syncSecrets(current.id, news.secrets);
          }

          // Sync — lifecycle policy (field-level patch so unchanged `timeout_seconds` never restarts its countdown)
          const desiredLifecycle = toLifecyclePolicyRequest(
            news.lifecyclePolicy,
            news.main !== undefined,
            programTimeoutSeconds,
          );
          const cur = current.lifecycle_policy;
          const patch: sandboxes.UpdateSandboxLifecyclePolicyRequest = {};
          let hasLifecyclePatch = false;

          const currentIdle = cur?.idle_expiry_seconds ?? null;
          const desiredIdle = desiredLifecycle?.idle_expiry_seconds;
          if (desiredIdle !== undefined) {
            const clearsIdle = desiredIdle === -1 || desiredIdle === 0;
            if (
              clearsIdle ? currentIdle !== null && currentIdle !== -1 : desiredIdle !== currentIdle
            ) {
              patch.idle_expiry_seconds = clearsIdle ? -1 : desiredIdle;
              hasLifecyclePatch = true;
            }
          } else if (
            olds?.lifecyclePolicy?.idleTimeout !== undefined &&
            news.main === undefined &&
            currentIdle !== null &&
            currentIdle !== -1
          ) {
            patch.idle_expiry_seconds = -1;
            hasLifecyclePatch = true;
          }

          if (desiredLifecycle?.on_idle_timeout !== undefined) {
            if (desiredLifecycle.on_idle_timeout !== (cur?.on_idle_timeout ?? undefined)) {
              patch.on_idle_timeout = desiredLifecycle.on_idle_timeout;
              hasLifecyclePatch = true;
            }
          } else if (
            olds?.lifecyclePolicy?.onIdleTimeout !== undefined &&
            cur?.on_idle_timeout != null
          ) {
            patch.on_idle_timeout = null;
            hasLifecyclePatch = true;
          }

          const currentTimeout = cur?.timeout_seconds ?? null;
          if (desiredLifecycle?.timeout_seconds !== undefined) {
            if (desiredLifecycle.timeout_seconds !== currentTimeout) {
              patch.timeout_seconds = desiredLifecycle.timeout_seconds;
              hasLifecyclePatch = true;
            }
          } else if (
            (olds?.lifecyclePolicy?.timeout !== undefined ||
              (olds?.main !== undefined && news.main === undefined)) &&
            currentTimeout !== null
          ) {
            patch.timeout_seconds = null;
            hasLifecyclePatch = true;
          }

          if (desiredLifecycle?.on_timeout !== undefined) {
            if (desiredLifecycle.on_timeout !== (cur?.on_timeout ?? undefined)) {
              patch.on_timeout = desiredLifecycle.on_timeout;
              hasLifecyclePatch = true;
            }
          } else if (olds?.lifecyclePolicy?.onTimeout !== undefined && cur?.on_timeout != null) {
            patch.on_timeout = null;
            hasLifecyclePatch = true;
          }

          if (desiredLifecycle?.wake_on_request !== undefined) {
            if (desiredLifecycle.wake_on_request !== (cur?.wake_on_request ?? undefined)) {
              patch.wake_on_request = desiredLifecycle.wake_on_request;
              hasLifecyclePatch = true;
            }
          } else if (
            olds?.lifecyclePolicy?.wakeOnRequest !== undefined &&
            cur?.wake_on_request != null
          ) {
            patch.wake_on_request = null;
            hasLifecyclePatch = true;
          }

          if (hasLifecyclePatch) {
            yield* sandboxes.updateSandboxLifecyclePolicy({
              sandbox_id: current.id,
              ...patch,
            });
          }

          // Sync — run state (if running a program, ensure running before deploying it)
          if (news.main !== undefined && current.status !== "running") {
            current = yield* syncRunState(current, "running");
          }

          // Sync — bundled program
          let url: string | undefined;
          let program: ProgramState | undefined;
          if (news.main !== undefined && programPort !== undefined) {
            const deployed = yield* deployProgram({
              id,
              sandboxId: current.id,
              toolboxProxyUrl: current.toolbox_proxy_url,
              source: {
                main: news.main,
                handler: news.handler,
                isExternal: news.isExternal,
                build: news.build,
              },
              port: programPort,
              public: news.public ?? false,
              env: {
                ...bindingEnv(bindings),
                ...alchemyEnv,
                ...news.env,
                PORT: String(programPort),
              },
              previous: output?.program,
              note: session.note,
            });
            url = deployed.url;
            program = deployed.state;
          }

          // Sync — exposed preview ports (only ports declared in `news.ports` are managed here)
          // Ports in state, or claimed by a reconcile that failed before saving it.
          const ownedPorts = [...new Set([...(previousManagedPorts ?? []), ...claimedBefore])];
          const needsPortSync =
            news.ports !== undefined ||
            ownedPorts.length > 0 ||
            (previousProgramPort !== undefined && previousProgramPort !== programPort);
          const syncedPorts = needsPortSync
            ? yield* syncPorts(current.id, news.ports, ownedPorts, {
                programPort,
                previousProgramPort,
              })
            : {
                previewUrls:
                  programPort !== undefined && url !== undefined ? { [programPort]: url } : {},
                managedPorts: [] as number[],
              };
          // Removed ports are gone now: claim only what is exposed.
          const settledLabels = labelsClaiming(desiredPorts);
          if (!deepEqual(claimingLabels, settledLabels)) {
            yield* sandboxes.setSandboxLabels({ sandbox_id: current.id, labels: settledLabels });
          }

          // Apply final requested run state (e.g. stopped/paused)
          if (current.status !== wantState) {
            current = yield* syncRunState(current, wantState);
          }

          let final = yield* sandboxes.getSandbox({ sandbox_id: current.id });
          // A restored sandbox can report `running` and then go back to `booting`
          // while it finishes restoring; return at readiness, not mid-transition.
          if (final.status !== wantState) {
            // Still transitioning: wait for the requested state (this fails on a
            // terminal `failed`/`lost`/`deleted`). Settled elsewhere: converge it.
            final = ["running", "stopped", "paused"].includes(final.status)
              ? yield* syncRunState(final, wantState)
              : yield* waitForSandbox(current.id, wantState);
          }
          return toSandboxAttributes(final, {
            previewUrls: syncedPorts.previewUrls,
            managedPorts: syncedPorts.managedPorts,
            url,
            program,
            derivedImage,
            // A reused sandbox keeps the mounts it was created with (an adopted
            // one, whose mounts we never saw, is assumed to match).
            mounts: reused ? (output?.mounts ?? mounts) : mounts,
            createOnly,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* deleteSandboxById(output.sandboxId, {
            stopFirst: (output.mounts?.length ?? 0) > 0,
          });
          if (output.derivedImage !== undefined) {
            yield* deleteImageById(output.derivedImage);
          }
        }),
      };
    }),
  );

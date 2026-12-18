import type * as events from "@distilled.cloud/daytona/v2/Events";
import type * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { NameOutsidePrefix } from "./CreateVolume.ts";
import type { ExistingApiKey } from "./DaytonaBindings.ts";
import type { Image } from "./Image.ts";
import type { StateFailed, StateTimeout } from "./internal/Wait.ts";
import type { VolumeMount } from "./MountVolume.ts";
import type {
  GpuSandboxImageRequired,
  SandboxLifecyclePolicy,
  SandboxNetworkPolicy,
  SnapshotRestoreUnsupportedProps,
} from "./Sandbox.ts";
import type { DaytonaSandbox } from "./SandboxClient.ts";
import type { Snapshot } from "./Snapshot.ts";

/** Options for {@link CreateSandbox}. */
export interface CreateSandboxOptions {
  /**
   * Restrict this binding to sandboxes whose names start with `prefix`.
   * Applied to `create`, `getOrCreate`, `createMacos`, `get`, `list`,
   * `search`, `waitMany`, `connectEvents` (including dynamic `.subscribe()`),
   * and `delete`.
   *
   * Note: `prefix` is enforced client-side by the binding wrapper; the minted
   * `ApiKey` still carries project-scoped sandbox permissions.
   */
  readonly prefix?: string;
  /**
   * Use this project API key instead of minting one. Minting needs a Daytona
   * user session at deploy; with an existing key, an API key is enough. The
   * key needs the sandbox permissions the host uses. Pass the key alone, or an
   * {@link ExistingApiKey} with `apiBaseUrl` / `toolboxBaseUrl` / `region` for
   * a Daytona deployment other than the default.
   */
  readonly apiKey?: ExistingApiKey["apiKey"] | ExistingApiKey;
}

/** Sandbox events socket whose `.subscribe()` also enforces the binding's `prefix`. */
export type ScopedSandboxEventsConnection = Omit<events.SandboxEventsConnection, "subscribe"> & {
  readonly subscribe: (
    ids: ReadonlyArray<string | events.SubscribeId>,
  ) => Effect.Effect<
    void,
    events.SandboxEventsError | sandboxes.GetSandboxError | NameOutsidePrefix
  >;
};

/**
 * Sandbox handle returned by {@link CreateSandbox}, whose `forkSandbox` and
 * `watchEvents` enforce `prefix`. Capture snapshots and images with
 * {@link CreateSnapshot} and {@link CreateImage}.
 */
export type ScopedDaytonaSandbox = Omit<
  DaytonaSandbox,
  "forkSandbox" | "watchEvents" | "createSnapshot" | "createImage"
> & {
  readonly forkSandbox: (
    input?: Omit<sandboxes.ForkSandboxRequest2, "sandbox_id">,
  ) => Effect.Effect<
    sandboxes.ForkSandboxOperation,
    sandboxes.ForkSandboxError | NameOutsidePrefix,
    RuntimeContext
  >;
  readonly watchEvents: () => Effect.Effect<
    ScopedSandboxEventsConnection,
    events.SandboxEventsError | events.ConnectSandboxEventsError,
    RuntimeContext | Scope.Scope
  >;
};

/**
 * A runtime sandbox create. Every field is optional; the binding's base
 * {@link Image} or {@link Snapshot}, if any, is the default boot source.
 *
 * Restoring a snapshot keeps the snapshot's resources, env, secrets, network
 * policy and volumes, so only `name`, `labels`, `lifecyclePolicy`, `ports`,
 * `regionId`, `createTimeout`, `idempotencyKey` and `wait` apply to it.
 */
export interface CreateSandboxInput {
  /**
   * Sandbox name. Names are not unique in Daytona; use
   * {@link CreateSandboxClient.getOrCreate} for one sandbox per name.
   * @default a random name (with the binding's `prefix`, if set)
   */
  readonly name?: string;
  /**
   * Image name or `img_...` id to boot. Exclusive with `snapshot`.
   * @default the binding's base `Image`, else Daytona's default image
   */
  readonly image?: string;
  /**
   * Snapshot name or id to restore, memory and disk. Exclusive with `image`.
   * @default the binding's base `Snapshot`
   */
  readonly snapshot?: string;
  /** Labels to set. `alchemy.*` keys are reserved for the owner labels the binding adds. */
  readonly labels?: Record<string, string>;
  /** Environment variables, set at create. Names starting with `DAYTONA_` are reserved. */
  readonly env?: Record<string, string>;
  /**
   * Project secrets to attach, by environment variable: `{ OPENAI_API_KEY: "OPENAI_API_KEY" }`.
   * Daytona doesn't yet put a secret under a variable of another name, so
   * the key must be the secret's name.
   * The variable holds a placeholder; Daytona substitutes the real value only in
   * outgoing requests to the secret's `allowedDomains`, which are set on the
   * {@link Secret}, not here.
   */
  readonly secrets?: Record<string, string>;
  /**
   * Outbound network policy. `allowDomains` alone implies `blockAll`.
   * @default the project's default network policy (open egress unless changed)
   */
  readonly networkPolicy?: SandboxNetworkPolicy;
  /**
   * Idle and wall-clock lifecycle. Any field left out comes from the
   * project's lifecycle defaults (`Daytona.Project`'s `lifecyclePolicy`),
   * then the platform default: a 300 s timeout that deletes an ephemeral
   * sandbox and pauses a persistent one. `timeout` can't be disabled and
   * restarts on every start and resume; `idleTimeout` is off unless set
   * (minimum 60 s).
   */
  readonly lifecyclePolicy?: SandboxLifecyclePolicy;
  /** Reserved CPU cores (1 core = 2 vCPUs). @default the platform minimum */
  readonly cpu?: number;
  /** Maximum CPU cores the sandbox can burst to (steps of 0.5, up to 64). @default 16 */
  readonly coresMax?: number;
  /** Reserved memory in MiB. @default the platform minimum */
  readonly memoryMib?: number;
  /** Maximum memory in MiB. */
  readonly memoryMaxMib?: number;
  /** Writable disk size in MiB. @default the platform minimum */
  readonly diskMib?: number;
  /** Maximum disk size in MiB. @default 262144 */
  readonly diskMaxMib?: number;
  /**
   * Keep the disk across stop/start and memory across pause/resume. Linux
   * stop, start, pause, resume and fork need it.
   * @default false
   */
  readonly persistent?: boolean;
  /** Use discounted interruptible capacity (Linux). @default false */
  readonly spot?: boolean;
  /**
   * `"gpu"` creates a Linux virtual machine with whole GPUs passed through
   * (needs an image and the organization's GPU access); a GPU sandbox can't
   * be `persistent` or `spot`. macOS sandboxes use {@link CreateSandboxClient.createMacos}.
   * @default "linux"
   */
  readonly class?: "linux" | "gpu";
  /** Number of GPUs (`class: "gpu"` only). @default 1 */
  readonly gpu?: number;
  /** GPU type (`class: "gpu"` only): `"h100"`, `"gb10"`, or several in order of preference. */
  readonly gpuType?: sandboxes.GpuTypeSelector;
  /**
   * Nested virtualization (Linux only): `/dev/kvm` in the sandbox. Needs the
   * organization's kvm sandboxes; a kvm sandbox can't be `persistent` or have
   * `mounts`, `secrets` or a `networkPolicy`.
   * @default false
   */
  readonly kvm?: boolean;
  /**
   * Region to create in, such as `earth` (anywhere).
   * @default the project's default region, then the organization's, then `earth`
   */
  readonly regionId?: string;
  /** Ports to expose when the sandbox starts. */
  readonly ports?: ReadonlyArray<number>;
  /** Default operating-system user. */
  readonly user?: string;
  /** Volumes to mount (`MountVolume` references or `CreateVolume` handles). */
  readonly mounts?: ReadonlyArray<VolumeMount>;
  /**
   * `Idempotency-Key`: a retried create with the same key and request returns
   * the first create's sandbox.
   * @default a new key per call
   */
  readonly idempotencyKey?: string;
  /**
   * How long the sandbox may take to reach `running`. `create` and
   * `getOrCreate` wait this long (5 minutes when unset). Without an
   * `idempotencyKey`, `create` deletes a sandbox that fails, doesn't start in
   * time, or whose wait is interrupted, since no caller holds it.
   * @default 1 hour on Daytona's side
   */
  readonly createTimeout?: Duration.Input;
  /**
   * Wait until the sandbox is `running` and return its handle. With `false`,
   * `create` returns an {@link AcceptedSandbox} as soon as Daytona accepts
   * it; call `waitUntilRunning(sandboxId)` for the handle later.
   * @default true
   */
  readonly wait?: boolean;
}

/** A sandbox create Daytona has accepted, returned by `create({ wait: false })`. */
export interface AcceptedSandbox {
  /** The sandbox ID. */
  readonly sandboxId: string;
  /** The sandbox name. */
  readonly name: string;
  /** The status Daytona reported on accept: `pending`, or the current status on an idempotent replay. */
  readonly status: string;
  /** The sandbox's toolbox base URL. */
  readonly toolboxProxyUrl: string;
  /** The create deadline, or `undefined` once the sandbox has reached its target status. */
  readonly createTimeoutAt: string | undefined;
}

/**
 * The client's bound image or snapshot has no name in the host's environment,
 * so `create` would boot Daytona's default image instead. Nothing is sent.
 * Redeploy the host so `envKey` is set, or pass `image` or `snapshot`.
 */
export class BootSourceNameMissing extends Data.TaggedError("Daytona.BootSourceNameMissing")<{
  /** The bound `Daytona.Image` or `Daytona.Snapshot`. */
  readonly resource: string;
  /** The host environment key its name is read from. */
  readonly envKey: string;
}> {
  override get message() {
    return `The name of ${this.resource}, which this CreateSandbox client boots from, is missing from the host's environment (${this.envKey}). Redeploy the host, or pass image or snapshot.`;
  }
}

/** Errors `create` can fail with before Daytona accepts the create. */
export type CreateSandboxAcceptError =
  | sandboxes.CreateSandboxError
  | sandboxes.CreateGpuSandboxError
  | sandboxes.CreateSandboxFromSnapshotError
  | BootSourceNameMissing
  | NameOutsidePrefix
  | SnapshotRestoreUnsupportedProps
  | GpuSandboxImageRequired
  | StateTimeout;

/** Runtime macOS sandbox create request, with Alchemy `mounts`. */
export type CreateMacosSandboxInput = Omit<sandboxes.CreateMacosSandboxRequest, "volumes"> & {
  /** Disk volumes to mount. */
  readonly mounts?: ReadonlyArray<VolumeMount>;
};

/** Runtime sandbox search filters, with `labels` as a plain object. */
export type SearchSandboxesInput = Omit<sandboxes.SearchSandboxesRequest, "labels"> & {
  readonly labels?: Record<string, string>;
};

export interface CreateSandboxClient {
  /** Create a Linux sandbox and return once Daytona accepts it, without waiting for it to run. */
  create(
    input: CreateSandboxInput & { readonly wait: false },
  ): Effect.Effect<AcceptedSandbox, CreateSandboxAcceptError, RuntimeContext>;
  /** Create a Linux sandbox, wait until `running`, and return its handle. */
  create(
    input?: CreateSandboxInput & { readonly wait?: true },
  ): Effect.Effect<
    ScopedDaytonaSandbox,
    CreateSandboxAcceptError | sandboxes.GetSandboxError | StateTimeout | StateFailed,
    RuntimeContext
  >;
  /** Create a Linux sandbox; `wait` decided at runtime returns either result. */
  create(
    input: CreateSandboxInput,
  ): Effect.Effect<
    AcceptedSandbox | ScopedDaytonaSandbox,
    CreateSandboxAcceptError | sandboxes.GetSandboxError | StateTimeout | StateFailed,
    RuntimeContext
  >;
  /** Create a macOS sandbox, wait until `running`, and return its handle. */
  createMacos(
    input: CreateMacosSandboxInput,
  ): Effect.Effect<
    ScopedDaytonaSandbox,
    | sandboxes.CreateMacosSandboxError
    | sandboxes.GetSandboxError
    | NameOutsidePrefix
    | StateTimeout
    | StateFailed,
    RuntimeContext
  >;
  /**
   * The sandbox named `name`, or a new one. Finds a live sandbox by its `name`
   * label, starting or resuming it when stopped or paused; otherwise creates
   * one with `input`, labelled `name=<name>` and sent with an
   * `Idempotency-Key` derived from the name and the request, so concurrent
   * callers converge on one sandbox (names alone aren't unique in Daytona). They
   * converge only through the same binding (its owner labels are part of the
   * request) and with the same `input`: keep per-request data out of it.
   * With `regionId`, only a sandbox in that region counts as found.
   */
  getOrCreate(
    name: string,
    input?: Omit<CreateSandboxInput, "name" | "wait" | "idempotencyKey">,
  ): Effect.Effect<
    ScopedDaytonaSandbox,
    | CreateSandboxAcceptError
    | sandboxes.SearchSandboxesError
    | sandboxes.GetSandboxError
    | sandboxes.StartSandboxError
    | sandboxes.ResumeSandboxError
    | StateTimeout
    | StateFailed,
    RuntimeContext
  >;
  /**
   * The live sandbox `getOrCreate(name)` would return, without starting or
   * creating one: labelled and named `name`, not deleted or failed, with its
   * current status. `undefined` when there is none. It starts from search,
   * which can lag a create by a few seconds.
   */
  find(
    name: string,
    options?: {
      readonly regionId?: string;
      /** Fall back to a `failed` sandbox when no live one matches, e.g. to delete it. @default false */
      readonly includeFailed?: boolean;
    },
  ): Effect.Effect<
    { readonly sandbox: ScopedDaytonaSandbox; readonly status: string } | undefined,
    sandboxes.SearchSandboxesError | sandboxes.GetSandboxError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Wait until an accepted sandbox is `running` and return its handle. */
  waitUntilRunning(
    sandboxId: string,
  ): Effect.Effect<
    ScopedDaytonaSandbox,
    sandboxes.GetSandboxError | NameOutsidePrefix | StateTimeout | StateFailed,
    RuntimeContext
  >;
  /** Fetch a sandbox handle by ID, or `undefined` if missing or deleted. */
  get(
    sandboxId: string,
  ): Effect.Effect<
    ScopedDaytonaSandbox | undefined,
    sandboxes.GetSandboxError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** List sandboxes in the project via `searchSandboxes` (paginated, scoped to `prefix` when set). */
  list(input?: {
    readonly limit?: number;
  }): Effect.Effect<sandboxes.SandboxListItem[], sandboxes.SearchSandboxesError, RuntimeContext>;
  /** Search sandboxes with filters (labels, status, class, image, region). */
  search(
    input?: SearchSandboxesInput,
  ): Effect.Effect<
    sandboxes.SandboxSearchPage,
    sandboxes.SearchSandboxesError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Batch-wait for up to 200 sandboxes to reach a target status. */
  waitMany(
    input: sandboxes.WaitSandboxesRequest,
  ): Effect.Effect<
    sandboxes.SandboxList,
    sandboxes.WaitSandboxesError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Open a real-time sandbox state event stream over WebSocket. */
  connectEvents(
    options?: events.ConnectSandboxEventsOptions,
  ): Effect.Effect<
    ScopedSandboxEventsConnection,
    | events.SandboxEventsError
    | events.ConnectSandboxEventsError
    | sandboxes.GetSandboxError
    | NameOutsidePrefix,
    RuntimeContext | Scope.Scope
  >;
  /** Delete a sandbox. Deleting a missing sandbox succeeds. */
  delete(
    sandboxId: string,
  ): Effect.Effect<
    void,
    sandboxes.DeleteSandboxError | sandboxes.GetSandboxError | NameOutsidePrefix,
    RuntimeContext
  >;
}

/**
 * Create, find, start and delete Daytona sandboxes at request time, one per
 * user, tenant, job or agent, from any host (Workers, Lambda, containers).
 * Pass a base {@link Image} or {@link Snapshot} built at deploy to boot from by
 * default, and `{ prefix }` to keep the binding to sandboxes whose names start
 * with it.
 *
 * Mints a {@link ApiKey} with `read:sandboxes`, `write:sandboxes`,
 * `delete:sandboxes` and `read:secrets` (or uses the `apiKey` option), and stamps `alchemy.stack`, `alchemy.stage` and
 * `alchemy.id` labels on every sandbox it creates. Daytona signs no
 * workload identity a host could federate with, so the host gets its own
 * key, kept `Redacted` in its environment. The key is project-wide: `prefix`
 * narrows what the binding's client touches, not what the key may do.
 *
 * ### Binding to a Host
 * **Example:** A Worker that creates sandboxes from a deploy-time image
 * ```typescript
 * import { Warm } from "./images.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: mints the host's project API key at deploy
 *     const sandboxes = yield* Daytona.CreateSandbox(Warm);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const sandbox = yield* sandboxes.create({
 *           lifecyclePolicy: { timeout: "10 minutes", onTimeout: "delete" },
 *         });
 *         const out = yield* sandbox.exec("node -v");
 *         return yield* HttpServerResponse.json(out);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * **Example:** Keep the binding to sandboxes named `agent-*`
 * ```typescript
 * // init: no base image, so sandboxes boot Daytona's default image
 * const sandboxes = yield* Daytona.CreateSandbox({ prefix: "agent-" });
 * ```
 *
 * ### Deploying Without a User Session
 * Minting a key needs a signed-in Daytona session at deploy. Pass an
 * existing project API key to deploy from CI with an API key only.
 *
 * **Example:** Use the deploy's own key instead of minting one
 * ```typescript
 * import { Warm } from "./images.ts";
 *
 * // init: read with Config.Redacted so it binds to the host as a secret
 * const apiKey = yield* Config.Redacted("DAYTONA_API_KEY");
 * const sandboxes = yield* Daytona.CreateSandbox(Warm, { apiKey });
 * ```
 *
 * ### One Sandbox per User
 * A stopped sandbox wakes fastest: starting one takes about 0.6–0.85 s,
 * while resuming a paused one takes about 2.5 s. Stop idle sandboxes
 * (`onIdleTimeout: "stop"`) unless their memory and running processes must
 * survive; pause them only then.
 *
 * **Example:** Get or create `dev-{user}`, stopped after 15 idle minutes
 * ```typescript
 * import { Warm } from "./images.ts";
 *
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox(Warm);
 * // runtime
 * const user = "alice";
 * const sandbox = yield* sandboxes.getOrCreate(`dev-${user}`, {
 *   persistent: true,
 *   labels: { user },
 *   lifecyclePolicy: {
 *     idleTimeout: "15 minutes",
 *     onIdleTimeout: "stop",
 *     timeout: "8 hours",
 *     onTimeout: "stop",
 *   },
 * });
 * const out = yield* sandbox.exec("git status", { cwd: "/home/daytona/repo" });
 * ```
 *
 * ### Ephemeral Sandbox per Request
 * **Example:** Boot, run a command, and delete when the request ends
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox();
 * // runtime
 * const sandbox = yield* Effect.acquireRelease(
 *   sandboxes.create({ lifecyclePolicy: { timeout: "10 minutes", onTimeout: "delete" } }),
 *   (s) => sandboxes.delete(s.sandboxId).pipe(Effect.ignore),
 * );
 * const out = yield* sandbox.exec("node -v");
 * ```
 *
 * ### Return Before the Sandbox Runs
 * **Example:** Accept the create now, connect later
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox();
 * // runtime
 * // Returns as soon as Daytona accepts the create (status `pending`).
 * const accepted = yield* sandboxes.create({ wait: false });
 * // Later, e.g. in another request:
 * const sandbox = yield* sandboxes.waitUntilRunning(accepted.sandboxId);
 * ```
 *
 * ### Waiting Until a Server Answers
 * **Example:** Wait for the dev server the image's entrypoint starts
 * ```typescript
 * import { Warm } from "./images.ts";
 *
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox(Warm);
 * // runtime
 * const branch = "main";
 * const sandbox = yield* sandboxes.getOrCreate(`preview-${branch}`, { ports: [3000] });
 * yield* sandbox.waitUntilReady({ port: 3000 }, { timeout: "1 minute" });
 * const port = yield* sandbox.getTcpPort(3000);
 * ```
 *
 * ### Secrets and a Locked-Down Network
 * **Example:** Attach a project secret and allow egress to one API only
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox();
 * // runtime
 * const sandbox = yield* sandboxes.create({
 *   // OPENAI_API_KEY holds a placeholder; Daytona swaps in the value only on
 *   // requests to the secret's allowedDomains.
 *   secrets: { OPENAI_API_KEY: "OPENAI_API_KEY" },
 *   networkPolicy: { allowDomains: ["api.openai.com"] },
 *   env: { NODE_ENV: "production" },
 *   cpu: 2,
 *   memoryMib: 4096,
 * });
 * ```
 *
 * ### Finding, Stopping and Deleting
 * **Example:** Find a user's sandboxes by label and stop them
 * ```typescript
 * // init
 * const sandboxes = yield* Daytona.CreateSandbox();
 * // runtime
 * const user = "alice";
 * const page = yield* sandboxes.search({ labels: { user } });
 * for (const item of page.sandboxes) {
 *   const sandbox = yield* sandboxes.get(item.id);
 *   if (sandbox) yield* sandbox.stopSandbox();
 * }
 * yield* sandboxes.delete(page.sandboxes[0]!.id);
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface CreateSandbox extends Binding.Service<
  CreateSandbox,
  "Daytona.CreateSandbox",
  (
    baseOrOptions?: Image | Snapshot | CreateSandboxOptions,
    options?: CreateSandboxOptions,
  ) => Effect.Effect<CreateSandboxClient>
> {}

export const CreateSandbox = Binding.Service<CreateSandbox>("Daytona.CreateSandbox");

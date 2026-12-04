import type * as events from "@distilled.cloud/daytona-v2/Events";
import type * as sandboxes from "@distilled.cloud/daytona-v2/sandboxes";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { NameOutsidePrefix } from "./CreateVolume.ts";
import type { ExistingApiKey } from "./DaytonaBindings.ts";
import type { Image } from "./Image.ts";
import type { StateFailed, StateTimeout } from "./internal/Wait.ts";
import type { VolumeMount } from "./MountVolume.ts";
import type { SnapshotRestoreUnsupportedProps } from "./Sandbox.ts";
import type { DaytonaV2Sandbox } from "./SandboxClient.ts";
import type { Snapshot } from "./Snapshot.ts";

/** Options for {@link CreateSandbox}. */
export interface CreateSandboxOptions {
  /**
   * Restrict this binding to sandboxes whose names start with `prefix`.
   * Applied to `create`, `createMacos`, `createFromSnapshot`, `get`, `list`,
   * `search`, `waitMany`, `connectEvents` (including dynamic `.subscribe()`),
   * and `delete`.
   *
   * Note: `prefix` is enforced client-side by the binding wrapper; the minted
   * `ProjectApiKey` still carries project-scoped sandbox permissions.
   */
  readonly prefix?: string;
  /**
   * Use this project API key instead of minting one. Minting needs a Daytona
   * v2 user session at deploy; with an existing key, an API key is enough. The
   * key needs the sandbox permissions the host uses.
   */
  readonly apiKey?: ExistingApiKey["apiKey"];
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

/** Sandbox handle returned by {@link CreateSandbox} whose `forkSandbox` and `watchEvents` enforce `prefix`. */
export type ScopedDaytonaV2Sandbox = Omit<DaytonaV2Sandbox, "forkSandbox" | "watchEvents"> & {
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

/** Runtime sandbox create request (Linux), with Alchemy `mounts`. */
export type CreateSandboxInput = Omit<sandboxes.CreateSandboxRequest, "volumes"> & {
  /** Volumes to mount (`MountVolume` references or `CreateVolume` handles). */
  readonly mounts?: ReadonlyArray<VolumeMount>;
};

/** Runtime macOS sandbox create request, with Alchemy `mounts`. */
export type CreateMacosSandboxInput = Omit<sandboxes.CreateMacosSandboxRequest, "volumes"> & {
  /** Disk volumes to mount. */
  readonly mounts?: ReadonlyArray<VolumeMount>;
};

/** Runtime sandbox restore request from a full snapshot. */
export type CreateSandboxFromSnapshotInput = sandboxes.CreateSandboxFromSnapshotRequest;

/** Runtime sandbox search filters, with `labels` as a plain object. */
export type SearchSandboxesInput = Omit<sandboxes.SearchSandboxesRequest, "labels"> & {
  readonly labels?: Record<string, string>;
};

export interface CreateSandboxClient {
  /** Create a Linux sandbox, wait until `running`, and return its handle. */
  create(
    input?: CreateSandboxInput,
  ): Effect.Effect<
    ScopedDaytonaV2Sandbox,
    | sandboxes.CreateSandboxError
    | sandboxes.CreateSandboxFromSnapshotError
    | sandboxes.GetSandboxError
    | NameOutsidePrefix
    | SnapshotRestoreUnsupportedProps
    | StateTimeout
    | StateFailed,
    RuntimeContext
  >;
  /** Create a macOS sandbox, wait until `running`, and return its handle. */
  createMacos(
    input: CreateMacosSandboxInput,
  ): Effect.Effect<
    ScopedDaytonaV2Sandbox,
    | sandboxes.CreateMacosSandboxError
    | sandboxes.GetSandboxError
    | NameOutsidePrefix
    | StateTimeout
    | StateFailed,
    RuntimeContext
  >;
  /** Restore a sandbox from a full snapshot, wait until `running`, and return its handle. */
  createFromSnapshot(
    input: CreateSandboxFromSnapshotInput,
  ): Effect.Effect<
    ScopedDaytonaV2Sandbox,
    | sandboxes.CreateSandboxFromSnapshotError
    | sandboxes.GetSandboxError
    | NameOutsidePrefix
    | StateTimeout
    | StateFailed,
    RuntimeContext
  >;
  /** Fetch a sandbox handle by ID, or `undefined` if missing or deleted. */
  get(
    sandboxId: string,
  ): Effect.Effect<
    ScopedDaytonaV2Sandbox | undefined,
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
 * Create, search, watch, and delete Daytona v2 sandboxes at runtime from any
 * host (Workers, Lambda, containers). Optionally pass a base {@link Image} or
 * {@link Snapshot} to boot from by default, and `{ prefix }` to restrict every
 * operation to sandboxes whose names start with `prefix`.
 *
 * Mints a least-privilege {@link ProjectApiKey} with `read:sandboxes`,
 * `write:sandboxes`, `delete:sandboxes`, `write:snapshots`, and `write:images`
 * (or uses the `apiKey` option instead), and stamps `alchemy.stack`, `alchemy.stage`, and `alchemy.id` labels on
 * every created sandbox.
 *
 * ### Ephemeral Sandbox per Request
 * **Example:** Boot from a base image, run a command, and clean up
 * ```typescript
 * const sandboxes = yield* DaytonaV2.CreateSandbox(Base);
 * return {
 *   fetch: Effect.gen(function* () {
 *     const sandbox = yield* Effect.acquireRelease(
 *       sandboxes.create({ lifecycle_policy: { timeout_seconds: 600, on_timeout: "delete" } }),
 *       (s) => sandboxes.delete(s.sandboxId).pipe(Effect.ignore),
 *     );
 *     const out = yield* sandbox.exec("node -v");
 *     return yield* HttpServerResponse.json(out);
 *   }),
 * };
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface CreateSandbox extends Binding.Service<
  CreateSandbox,
  "DaytonaV2.CreateSandbox",
  (
    baseOrOptions?: Image | Snapshot | CreateSandboxOptions,
    options?: CreateSandboxOptions,
  ) => Effect.Effect<CreateSandboxClient>
> {}

export const CreateSandbox = Binding.Service<CreateSandbox>("DaytonaV2.CreateSandbox");

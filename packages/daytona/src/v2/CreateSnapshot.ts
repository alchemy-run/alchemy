import type * as snapshots from "@distilled.cloud/daytona/v2/snapshots";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { NameOutsidePrefix } from "./CreateVolume.ts";
import type { StateFailed, StateTimeout } from "./internal/Wait.ts";
import type { SnapshotAttributes } from "./Snapshot.ts";

export interface CaptureSnapshotInput {
  /** Source sandbox ID. */
  readonly sandboxId: string;
  /** Project-unique snapshot name. */
  readonly name: string;
}

export interface CreateSnapshotClient {
  /** Capture a full memory+disk snapshot of a sandbox and wait until `ready`. */
  capture(
    input: CaptureSnapshotInput,
  ): Effect.Effect<
    SnapshotAttributes,
    | snapshots.CreateSandboxSnapshotError
    | snapshots.GetSnapshotError
    | StateTimeout
    | StateFailed
    | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Fetch a snapshot by ID or name, or `undefined`. */
  get(
    idOrName: string,
  ): Effect.Effect<SnapshotAttributes | undefined, snapshots.GetSnapshotError, RuntimeContext>;
  /**
   * List the project's snapshots (within `prefix`, when set), optionally by
   * exact `name` or source `sandbox_id`. Backed by snapshot search, so a
   * snapshot captured or deleted a moment ago may not show yet.
   */
  list(
    input?: Pick<snapshots.SearchSnapshotsRequest, "name" | "sandbox_id" | "limit">,
  ): Effect.Effect<SnapshotAttributes[], snapshots.SearchSnapshotsError, RuntimeContext>;
  /** Search snapshots with filters. */
  search(
    input?: snapshots.SearchSnapshotsRequest,
  ): Effect.Effect<
    snapshots.SnapshotSearchPage,
    snapshots.SearchSnapshotsError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Delete a snapshot and wait until gone. Deleting a missing snapshot succeeds. */
  delete(
    idOrName: string,
  ): Effect.Effect<
    void,
    snapshots.DeleteSnapshotError | snapshots.GetSnapshotError | StateTimeout | NameOutsidePrefix,
    RuntimeContext
  >;
}

export interface CreateSnapshotOptions {
  /** Restrict captured names to start with this prefix. */
  readonly prefix?: string;
}

/**
 * Capture, search, and delete Daytona v2 full sandbox snapshots at runtime
 * from any host.
 *
 * Mints a project-wide {@link ProjectApiKey} with `read:snapshots`,
 * `write:snapshots`, `delete:snapshots`, and `write:sandboxes`. Daytona v2
 * signs no workload identity a host could federate with, so the host gets its
 * own key, kept `Redacted` in its environment. Snapshots captured at runtime
 * are not deleted when the stack is destroyed.
 *
 * Only a running or paused persistent Linux sandbox with no volume mounted
 * can be captured. Restoring a snapshot takes about 2.7 s and brings back its
 * running processes.
 *
 * ### Binding to a Host
 * **Example:** A Worker that checkpoints a user's sandbox
 * ```typescript
 * import { Warm } from "./images.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const sandboxes = yield* DaytonaV2.CreateSandbox(Warm);
 *     const snaps = yield* DaytonaV2.CreateSnapshot({ prefix: "ckpt-" });
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const sandbox = yield* sandboxes.getOrCreate("agent", { persistent: true });
 *         const saved = yield* snaps.capture({ sandboxId: sandbox.sandboxId, name: "ckpt-agent" });
 *         return yield* HttpServerResponse.json({ snapshotId: saved.snapshotId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(DaytonaV2.CreateSandboxHttp, DaytonaV2.CreateSnapshotHttp))),
 * ) {}
 * ```
 *
 * ### Capturing a Sandbox Checkpoint
 * **Example:** Save a warm agent checkpoint and restore it later
 * ```typescript
 * import { Warm } from "./images.ts";
 *
 * // init
 * const sandboxes = yield* DaytonaV2.CreateSandbox(Warm);
 * const snaps = yield* DaytonaV2.CreateSnapshot({ prefix: "ckpt-" });
 * // runtime
 * const runId = "run-42";
 * const sandbox = yield* sandboxes.getOrCreate("agent", { persistent: true });
 * const saved = yield* snaps.capture({ sandboxId: sandbox.sandboxId, name: `ckpt-${runId}` });
 * const restored = yield* sandboxes.create({ snapshot: saved.name });
 * ```
 *
 * ### Cleaning Up Checkpoints
 * **Example:** Delete every checkpoint of a finished run
 * ```typescript
 * // init
 * const snaps = yield* DaytonaV2.CreateSnapshot({ prefix: "ckpt-" });
 * // runtime: `delete` waits until the snapshot is gone
 * const runId = "run-42";
 * const page = yield* snaps.search({ name_prefix: `ckpt-${runId}` });
 * yield* Effect.forEach(page.snapshots, (s) => snaps.delete(s.id));
 * ```
 *
 * @binding
 * @product Snapshot
 */
export interface CreateSnapshot extends Binding.Service<
  CreateSnapshot,
  "DaytonaV2.CreateSnapshot",
  (options?: CreateSnapshotOptions) => Effect.Effect<CreateSnapshotClient>
> {}

export const CreateSnapshot = Binding.Service<CreateSnapshot>("DaytonaV2.CreateSnapshot");

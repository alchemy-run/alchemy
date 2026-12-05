import type * as snapshots from "@distilled.cloud/daytona-v2/snapshots";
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
  /** List snapshots in the project. */
  list(
    input?: Omit<snapshots.ListSnapshotsRequest, "cursor">,
  ): Effect.Effect<
    SnapshotAttributes[],
    snapshots.ListSnapshotsError | snapshots.SearchSnapshotsError,
    RuntimeContext
  >;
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
 * Mints a least-privilege {@link ProjectApiKey} with `read:snapshots`,
 * `write:snapshots`, `delete:snapshots`, and `write:sandboxes`.
 *
 * ### Capturing a Sandbox Checkpoint
 * **Example:** Save a warm agent checkpoint at runtime
 * ```typescript
 * const snaps = yield* DaytonaV2.CreateSnapshot({ prefix: "ckpt-" });
 * const saved = yield* snaps.capture({ sandboxId: sandbox.sandboxId, name: `ckpt-${runId}` });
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

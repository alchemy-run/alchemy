/**
 * `AI.Workspaces` on snapshots of a Daytona sandbox's memory and disk.
 *
 * @module
 */
import type * as Layer from "effect/Layer";
import { nativeWorkspaces } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/** Options of {@link SnapshotWorkspaces}. */
export interface SnapshotWorkspacesOptions {
  /**
   * The directory inside the sandbox where commands start and relative file
   * paths resolve.
   * @default "/workspace"
   */
  readonly directory?: string;
}

const normalizeDirectory = (directory: string) => directory.replace(/\/+$/, "") || "/";

/**
 * Keep each sandbox's whole disk and memory in a Daytona full snapshot.
 * `suspend` captures a snapshot of the sandbox and deletes the sandbox, and
 * the next `open` restores a new sandbox from it with every file, install,
 * and running process where the last one left off.
 *
 * Snapshots work in every Daytona organization without `disk_volumes`, and
 * give each sandbox a full POSIX file system (including `git` and package
 * managers) isolated to that sandbox alone.
 *
 * A snapshot is captured by `suspend` (and replaces the previous one only
 * after the new capture is ready and the old sandbox is deleted). Automatic
 * `idleTimeout` or `timeout` stops or pauses the sandbox and leaves it in
 * the project until `open` wakes it or an explicit `suspend` captures and
 * deletes it. Within one host (such as a Durable Object), `open`, `suspend`
 * and `remove` are serialized per key; across independent hosts, do not call
 * `open` concurrently with `suspend` for the same key. A session that has a
 * snapshot keeps the base it started from, so a new base image reaches new
 * sessions only. `remove` deletes both the sandbox and its snapshots.
 *
 * Only `AIDaytona.Sandboxes` keeps these: every other `Sandboxes` Layer
 * refuses them when it deploys.
 *
 * **Example:** Sandboxes that keep their disk, memory and running processes
 * ```typescript
 * import * as AIDaytona from "@alchemy.run/ai/Daytona";
 * import * as Daytona from "@alchemy.run/daytona";
 * import * as Layer from "effect/Layer";
 *
 * const Base = Daytona.Image("Base", { image: "node:22-bookworm" });
 *
 * export const Sandboxes = AIDaytona.Sandboxes(Base).pipe(
 *   Layer.provide(AIDaytona.SnapshotWorkspaces()),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/daytona
 */
export const SnapshotWorkspaces = (
  options: SnapshotWorkspacesOptions = {},
): Layer.Layer<Workspaces> =>
  nativeWorkspaces(
    "AIDaytona.Sandboxes",
    { kind: "snapshot" },
    normalizeDirectory(options.directory ?? "/workspace"),
  );

/**
 * `AI.Workspaces` on a Daytona volume.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/** Options of {@link VolumeWorkspaces}. */
export interface VolumeWorkspacesOptions {
  /**
   * Where the volume is mounted in each sandbox. A sandbox works in
   * `<path>/<key>`.
   * @default "/mnt/workspaces"
   */
  readonly path?: string;
}

/**
 * Keep each sandbox's files on a Daytona volume: a disk backed by object
 * storage that lasts until you delete it, so a session finds its checkout
 * and its installs again after Daytona stops or deletes its sandbox, and
 * after every deploy and every new snapshot.
 *
 * Daytona mounts a volume when it creates a sandbox, so
 * `AIDaytona.Sandboxes` creates each one with the volume at `path`. No
 * other `Sandboxes` Layer can: it refuses these workspaces when it deploys.
 *
 * Every sandbox mounts the same volume and works in a directory of its
 * own, `<path>/<key>`. Nothing stops a command from reading another
 * sandbox's directory, so keep one tenant's sandboxes on one volume.
 *
 * The volume is backed by object storage, so it is not a POSIX file
 * system: writing a whole file works, and appending to an existing one
 * does not. Tools that append, such as a log written with `>>`, need the
 * sandbox's own disk.
 *
 * **Example:** Workspaces that outlive their sandboxes
 * ```typescript
 * import * as AIDaytona from "@alchemy.run/ai/Daytona";
 * import * as Daytona from "@alchemy.run/daytona";
 * import * as Layer from "effect/Layer";
 *
 * const Base = Daytona.Snapshot("Base", { image: "node:22-bookworm", cpu: 1, memory: 1, disk: 3 });
 * const Files = Daytona.Volume("Workspaces", {});
 *
 * export const Sandboxes = AIDaytona.Sandboxes(Base).pipe(
 *   Layer.provide(AIDaytona.VolumeWorkspaces(Files)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/daytona
 */
export const VolumeWorkspaces = <E, R>(
  volume: Effect.Effect<Daytona.Volume, E, R>,
  options: VolumeWorkspacesOptions = {},
): Layer.Layer<Workspaces, never, R> =>
  workspacesFromMount(
    Effect.flatMap(volume, (target) =>
      Daytona.MountVolume(target, { path: options.path ?? "/mnt/workspaces" }),
    ),
    "AIDaytona.Sandboxes",
  ).pipe(Layer.provide(Daytona.MountVolumeLive));

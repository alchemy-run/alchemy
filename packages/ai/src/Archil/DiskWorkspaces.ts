/**
 * `AI.Workspaces` on an Archil disk.
 *
 * @module
 */
import * as Archil from "@alchemy.run/archil";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";

/** Options of {@link DiskWorkspaces}. */
export interface DiskWorkspacesOptions {
  /**
   * Where the disk is mounted in each sandbox. A sandbox works in
   * `<path>/<key>`.
   * @default "/mnt/workspaces"
   */
  readonly path?: string;
}

/**
 * Keep each sandbox's files on an Archil disk: a POSIX file system over
 * object storage that lasts until you delete it, so a session finds its
 * checkout and its installs again after its sandbox is deleted, and after
 * every deploy and every new image. `git` and package installs work on it.
 *
 * Archil mounts a disk when it creates a sandbox, so `AIArchil.Sandboxes`
 * creates each one with the disk at `path`. No other `Sandboxes` Layer can:
 * it refuses these workspaces when it deploys.
 *
 * Every sandbox mounts the same disk and works in a directory of its own,
 * `<path>/<key>`. Archil shares the disk between them, and nothing stops a
 * command from reading another sandbox's directory, so keep one tenant's
 * sandboxes on one disk.
 *
 * **Example:** Workspaces that outlive their sandboxes
 * ```typescript
 * import * as AIArchil from "@alchemy.run/ai/Archil";
 * import * as Archil from "@alchemy.run/archil";
 * import * as Layer from "effect/Layer";
 *
 * const Base = Archil.Image("Base", { image: "node:22-bookworm" });
 * const Files = Archil.Disk("Workspaces", {});
 *
 * export const Sandboxes = AIArchil.Sandboxes(Base).pipe(
 *   Layer.provide(AIArchil.DiskWorkspaces(Files)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/archil
 */
export const DiskWorkspaces = <E, R>(
  disk: Effect.Effect<Archil.Disk, E, R>,
  options: DiskWorkspacesOptions = {},
): Layer.Layer<Workspaces, never, R> =>
  workspacesFromMount(
    Effect.flatMap(disk, (target) =>
      Archil.MountDisk(target, { path: options.path ?? "/mnt/workspaces" }),
    ),
    "AIArchil.Sandboxes",
  ).pipe(Layer.provide(Archil.MountDiskLive));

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
 * Keep each sandbox's files on a Daytona volume, which lasts until you delete
 * it, so a session finds its checkout and its installs again after its
 * sandbox is stopped or deleted, and after every deploy and every new image.
 *
 * Daytona mounts a volume when it creates a sandbox, so
 * `AIDaytona.Sandboxes` creates each one with the volume at `path`. No
 * other `Sandboxes` Layer can: it refuses these workspaces when it deploys.
 *
 * Every sandbox mounts the same volume and works in a directory of its
 * own, `<path>/<key>`. Nothing stops a command from reading another
 * sandbox's directory, so keep one tenant's sandboxes on one volume.
 *
 * A `"bucket"` volume works in every organization. It is object storage, not
 * a POSIX file system: writing a whole file works, and appending to an
 * existing one or renaming it does not, so git needs the sandbox's own disk.
 * It mounts only in an image with CA certificates, which `-slim` images leave
 * out. A `"disk"` volume, `Daytona.Volume`'s default, needs the
 * organization's `disk_volumes` feature.
 *
 * Writes reach the volume in the background. A stopped sandbox starts again
 * with its own disk, but one created right after another was deleted may not
 * see the last writes yet.
 *
 * **Example:** Workspaces that outlive their sandboxes
 * ```typescript
 * import * as AIDaytona from "@alchemy.run/ai/Daytona";
 * import * as Daytona from "@alchemy.run/daytona";
 * import * as Layer from "effect/Layer";
 *
 * const Base = Daytona.Image("Base", { image: "node:22-bookworm" });
 * const Files = Daytona.Volume("Workspaces", { type: "bucket" });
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

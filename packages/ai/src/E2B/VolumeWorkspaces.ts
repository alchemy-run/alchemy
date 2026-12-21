/**
 * `AI.Workspaces` on an E2B volume.
 *
 * @module
 */
import * as E2B from "@alchemy.run/e2b";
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
 * Keep each sandbox's files on an E2B volume: a file system that lasts
 * until you delete it, so a session finds its checkout and its installs
 * again after E2B kills its sandbox, and after every deploy and every new
 * template.
 *
 * E2B mounts a volume when it creates a sandbox, so `AIE2B.Sandboxes`
 * creates each one with the volume at `path`. No other `Sandboxes` Layer
 * can: it refuses these workspaces when it deploys. A sandbox that is
 * already running keeps the mounts it started with.
 *
 * Every sandbox mounts the same volume and works in a directory of its
 * own, `<path>/<key>`. Nothing stops a command from reading another
 * sandbox's directory, so keep one tenant's sandboxes on one volume.
 *
 * E2B enables volumes per team. On a team without them the deploy fails
 * with `VolumesNotEnabled`.
 *
 * **Example:** Workspaces that outlive their sandboxes
 * ```typescript
 * import * as AIE2B from "@alchemy.run/ai/E2B";
 * import * as E2B from "@alchemy.run/e2b";
 * import * as Layer from "effect/Layer";
 *
 * const Base = E2B.Template("Base", { image: "node:22-bookworm" });
 * const Files = E2B.Volume("Workspaces", {});
 *
 * export const Sandboxes = AIE2B.Sandboxes(Base).pipe(
 *   Layer.provide(AIE2B.VolumeWorkspaces(Files)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/e2b
 */
export const VolumeWorkspaces = <E, R>(
  volume: Effect.Effect<E2B.Volume, E, R>,
  options: VolumeWorkspacesOptions = {},
): Layer.Layer<Workspaces, never, R> =>
  workspacesFromMount(
    Effect.flatMap(volume, (target) =>
      E2B.MountVolume(target, { path: options.path ?? "/mnt/workspaces" }),
    ),
    "AIE2B.Sandboxes",
  ).pipe(Layer.provide(E2B.MountVolumeLive));

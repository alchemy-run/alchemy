/**
 * `AI.Workspaces` on a Modal Volume.
 *
 * @module
 */
import * as Modal from "@alchemy.run/modal";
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
 * Keep each sandbox's files on a Modal Volume: a file system that lasts
 * until you delete it, so a session finds its checkout and its installs
 * again in the next sandbox, after every deploy and every new image.
 *
 * Modal mounts a volume when it creates a sandbox, so `AIModal.Sandboxes`
 * creates each one with the volume at `path`. No other `Sandboxes` Layer
 * can: it refuses these workspaces when it deploys. The program that
 * creates the sandboxes is granted the volume's environment.
 *
 * A Modal sandbox has no pause and lives a day at most. With these
 * workspaces `suspend` ends the sandbox, and the next `open` starts a new
 * one on the same files. Modal saves a sandbox's writes to the volume in
 * the background and when it ends, so a sandbox that is killed can lose
 * its last few seconds of writes.
 *
 * Every sandbox mounts the same volume and works in a directory of its
 * own, `<path>/<key>`. Nothing stops a command from reading another
 * sandbox's directory, so keep one tenant's sandboxes on one volume.
 *
 * **Example:** Workspaces that outlive their sandboxes
 * ```typescript
 * import * as AIModal from "@alchemy.run/ai/Modal";
 * import * as Modal from "@alchemy.run/modal";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * const Base = Effect.gen(function* () {
 *   const app = yield* Modal.App("App", {});
 *   return yield* Modal.Image("Base", { app, image: "node:22-bookworm" });
 * });
 * const Files = Modal.Volume("Workspaces", {});
 *
 * export const Sandboxes = AIModal.Sandboxes(Base).pipe(
 *   Layer.provide(AIModal.VolumeWorkspaces(Files)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/modal
 */
export const VolumeWorkspaces = <E, R>(
  volume: Effect.Effect<Modal.Volume, E, R>,
  options: VolumeWorkspacesOptions = {},
): Layer.Layer<Workspaces, never, R> =>
  workspacesFromMount(
    Effect.flatMap(volume, (target) =>
      Modal.MountVolume(target, { path: options.path ?? "/mnt/workspaces" }),
    ),
    "AIModal.Sandboxes",
  ).pipe(Layer.provide(Modal.MountVolumeLive));

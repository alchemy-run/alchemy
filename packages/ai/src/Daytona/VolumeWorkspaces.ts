/**
 * `AI.Workspaces` on a Daytona volume.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Workspaces } from "../Workspaces.ts";

/** Options of {@link VolumeWorkspaces}. */
export interface VolumeWorkspacesOptions {
  /**
   * Where the volume is mounted in each sandbox. Each sandbox mounts only its
   * own subpath there and works in `path`.
   * @default "/mnt/workspaces"
   */
  readonly path?: string;
  /**
   * Subdirectory (disk) or key prefix (bucket) under which each sandbox's
   * subpath (`<prefix>/<key>`) lives on the volume. Omit to mount `<key>`
   * directly at the volume root.
   */
  readonly prefix?: string;
}

const normalizePath = (path: string) => path.replace(/\/+$/, "") || "/";

const normalizePrefix = (prefix: string | undefined) => {
  const trimmed = prefix?.replace(/^\/+|\/+$/g, "");
  return trimmed ? trimmed : undefined;
};

/**
 * Keep each sandbox's files on a Daytona volume, which lasts until you delete
 * it, so a session finds its checkout and its installs again after its
 * sandbox is stopped or deleted, and after every deploy and every new image.
 *
 * Daytona mounts a volume when it creates a sandbox, so
 * `AIDaytona.Sandboxes` creates each one with the volume at `path`, scoped by
 * Daytona's native `subpath` to that sandbox's key (`<prefix>/<key>`, or
 * `<key>` when `prefix` is omitted). Each sandbox sees only its own subpath
 * at `path`, so sessions are isolated at the mount boundary. If multiple
 * `AIDaytona.Sandboxes` Layers share one volume, pass distinct `prefix`
 * values so identical session keys do not overlap. No other `Sandboxes` Layer
 * can mount a Daytona volume: it refuses these workspaces when it deploys.
 *
 * A `"bucket"` volume works in every organization. It is object storage, not
 * a POSIX file system: writing a whole file works, and appending to an
 * existing one or renaming it does not, so git needs the sandbox's own disk
 * (or {@link SnapshotWorkspaces}). It mounts only in an image with CA
 * certificates, which `-slim` images leave out. A `"disk"` volume,
 * `Daytona.Volume`'s default, needs the organization's `disk_volumes`
 * feature.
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
  Layer.effect(
    Workspaces,
    Effect.gen(function* () {
      const context = yield* Effect.context<R | Daytona.MountVolume>();
      // A mount a sandbox is created with is the creating program's to bind:
      // its host is granted the storage, not what the sandbox starts from.
      const creator = yield* Binding.Host;
      const mountPath = normalizePath(options.path ?? "/mnt/workspaces");
      const prefix = normalizePrefix(options.prefix);
      const bound = Effect.flatMap(volume, (target) =>
        Daytona.MountVolume(target, {
          path: mountPath,
          ...(prefix === undefined ? {} : { subpath: prefix }),
        }),
      ).pipe(Effect.provideContext(context), Effect.orDie);
      return {
        mount: Effect.map(
          creator === undefined ? bound : bound.pipe(Binding.withHost(creator)),
          (mounted) => ({
            lasting: true,
            // Each sandbox mounts only its own subpath at `mountPath`.
            open: () => Effect.succeed({ directory: mountPath }),
            mounts: { platform: "AIDaytona.Sandboxes", entries: [mounted] },
          }),
        ),
      };
    }),
  ).pipe(Layer.provide(Daytona.MountVolumeLive));

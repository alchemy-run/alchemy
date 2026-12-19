import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindMount } from "../internal/Mount.ts";

export interface MountInMemoryVolumeOptions {
  /** Absolute path in the container the volume is mounted at, e.g. `/scratch`. */
  path: string;
  /**
   * Most the volume may hold, e.g. `512Mi`. Files in it count against the
   * container's memory limit either way.
   * @default the sum of the containers' memory limits
   */
  sizeLimit?: string;
}

/** A volume mounted into the running container. */
export interface MountedVolume {
  /** Where the volume is mounted (same value as the `path` option). */
  readonly path: string;
}

/**
 * Mount an in-memory volume into the Cloud Run service, job or worker pool
 * this program runs in: scratch space that lives as long as the instance
 * (a job's task), shared by its containers. Its files use the instance's
 * memory.
 *
 * ### Scratch space in memory
 * **Example:** A job that stages files in memory
 * ```typescript
 * export class Export extends GCP.Run.Job<Export>()(
 *   "Export",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const scratch = yield* GCP.Run.MountInMemoryVolume({ path: "/scratch", sizeLimit: "512Mi" });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       run: fs.writeFileString(`${scratch.path}/report.csv`, "id,total\n").pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(GCP.Run.MountInMemoryVolumeLive)),
 * ) {}
 * ```
 *
 * @binding
 * @category Run
 */
export interface MountInMemoryVolume extends Binding.Service<
  MountInMemoryVolume,
  "GCP.Run.MountInMemoryVolume",
  (options: MountInMemoryVolumeOptions) => Effect.Effect<MountedVolume>
> {}

export const MountInMemoryVolume = Binding.Service<MountInMemoryVolume>(
  "GCP.Run.MountInMemoryVolume",
  { local: true },
);

/**
 * {@link MountInMemoryVolume}: attaches a memory-backed `emptyDir` volume to
 * the host at deploy time; at runtime it returns the mount path.
 *
 * @layer
 * @provides GCP.Run.MountInMemoryVolume
 * @category Run
 */
export const MountInMemoryVolumeLive = Layer.succeed(
  MountInMemoryVolume,
  Effect.fn("GCP.Run.MountInMemoryVolume")(function* (options: MountInMemoryVolumeOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* bindMount({
        binding: "GCP.Run.MountInMemoryVolume",
        target: options.path,
        volume: {
          source: { emptyDir: { medium: "MEMORY", sizeLimit: options.sizeLimit } },
          mountPath: options.path,
        },
      });
    }
    return { path: options.path };
  }),
);

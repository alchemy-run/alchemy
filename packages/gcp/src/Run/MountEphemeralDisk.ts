import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindMount } from "../internal/Mount.ts";
import type { MountedVolume } from "./MountInMemoryVolume.ts";

export interface MountEphemeralDiskOptions {
  /** Absolute path in the container the disk is mounted at, e.g. `/work`. */
  path: string;
  /**
   * Most the disk may hold, e.g. `10Gi`.
   * @default no limit beyond the instance's ephemeral storage
   */
  sizeLimit?: string;
}

/**
 * Mount an ephemeral disk into the Cloud Run service, job or worker pool
 * this program runs in: scratch space on local disk rather than in
 * memory, gone when the instance (a job's task) stops.
 *
 * ### Scratch space on disk
 * **Example:** A job that unpacks an archive on disk
 * ```typescript
 * export class Unpack extends GCP.Run.Job<Unpack>()(
 *   "Unpack",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const work = yield* GCP.Run.MountEphemeralDisk({ path: "/work", sizeLimit: "10Gi" });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       run: fs.makeDirectory(`${work.path}/unpacked`).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(GCP.Run.MountEphemeralDiskLive)),
 * ) {}
 * ```
 *
 * @binding
 * @category Run
 */
export interface MountEphemeralDisk extends Binding.Service<
  MountEphemeralDisk,
  "GCP.Run.MountEphemeralDisk",
  (options: MountEphemeralDiskOptions) => Effect.Effect<MountedVolume>
> {}

export const MountEphemeralDisk = Binding.Service<MountEphemeralDisk>(
  "GCP.Run.MountEphemeralDisk",
  { local: true },
);

/**
 * {@link MountEphemeralDisk}: attaches a disk-backed `emptyDir` volume to the
 * host at deploy time; at runtime it returns the mount path.
 *
 * @layer
 * @provides GCP.Run.MountEphemeralDisk
 * @category Run
 */
export const MountEphemeralDiskLive = Layer.succeed(
  MountEphemeralDisk,
  Effect.fn("GCP.Run.MountEphemeralDisk")(function* (options: MountEphemeralDiskOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* bindMount({
        binding: "GCP.Run.MountEphemeralDisk",
        target: options.path,
        volume: {
          source: { emptyDir: { medium: "DISK", sizeLimit: options.sizeLimit } },
          mountPath: options.path,
        },
      });
    }
    return { path: options.path };
  }),
);

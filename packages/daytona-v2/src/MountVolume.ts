import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Sandbox } from "./Sandbox.ts";
import type { Volume } from "./Volume.ts";

/** A volume a mount names: a `DaytonaV2.Volume` or runtime `CreateVolume` handle. */
export interface MountableVolume {
  readonly volumeId: string | Effect.Effect<string, never, RuntimeContext>;
}

/** A volume mounted at a path inside a Daytona v2 sandbox. */
export interface VolumeMount {
  /** The volume. */
  readonly volume: MountableVolume;
  /** Absolute path in the sandbox. */
  readonly path: string;
  /** Subdirectory (disk) or key prefix (bucket). */
  readonly subpath?: string;
  /** Mount read-only (bucket volumes only). */
  readonly readOnly?: boolean;
}

export interface MountVolumeOptions {
  /** Absolute path in the sandbox. */
  readonly path: string;
  /** Subdirectory (disk) or key prefix (bucket). */
  readonly subpath?: string;
  /** Mount read-only (bucket volumes only). */
  readonly readOnly?: boolean;
}

/** Resolve the volume ID behind a mount entry. */
export const volumeIdOf = (volume: MountableVolume) =>
  typeof volume.volumeId === "string" ? Effect.succeed(volume.volumeId) : volume.volumeId;

const isSandboxHost = (value: unknown): value is Sandbox =>
  typeof value === "object" &&
  value !== null &&
  (value as { Type?: string }).Type === "DaytonaV2.Sandbox";

/**
 * Mount a {@link Volume} at a path.
 *
 * Inside a `DaytonaV2.Sandbox` program, attaches the volume mount directly to
 * that sandbox. Inside any other host (Worker, Lambda, container), resolves
 * the volume ID and returns a {@link VolumeMount} entry for
 * `CreateSandbox.create({ mounts })`.
 *
 * ### Mounting a Volume in a Sandbox Program
 * **Example:** Serve files from a persistent volume
 * ```typescript
 * const App = DaytonaV2.Sandbox("App", {
 *   main: import.meta.filename,
 *   init: Effect.gen(function* () {
 *     const data = yield* DaytonaV2.MountVolume(Data, { path: "/data" });
 *     return { data };
 *   }).pipe(Effect.provide(DaytonaV2.MountVolumeLive)),
 * });
 * ```
 *
 * ### Mounting a Volume in Runtime-Created Sandboxes
 * **Example:** Attach a shared cache to every sandbox created at runtime
 * ```typescript
 * const init = Effect.gen(function* () {
 *   const sandboxes = yield* DaytonaV2.CreateSandbox();
 *   const cache = yield* DaytonaV2.MountVolume(Cache, { path: "/cache" });
 *   return { sandboxes, cache };
 * }).pipe(
 *   Effect.provide(Layer.mergeAll(DaytonaV2.CreateSandboxHttp, DaytonaV2.MountVolumeLive)),
 * );
 * ```
 *
 * @binding
 * @product Volume
 */
export interface MountVolume extends Binding.Service<
  MountVolume,
  "DaytonaV2.MountVolume",
  (volume: Volume, options: MountVolumeOptions) => Effect.Effect<VolumeMount>
> {}

export const MountVolume = Binding.Service<MountVolume>("DaytonaV2.MountVolume");

/** {@link MountVolume} implementation; works on any host. */
export const MountVolumeLive = Layer.effect(
  MountVolume,
  Effect.succeed(
    Effect.fn(function* (volume: Volume, options: MountVolumeOptions) {
      const volumeId = yield* volume.volumeId;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const host = yield* Binding.Host;
        if (isSandboxHost(host)) {
          yield* host.bind`DaytonaV2.MountVolume(${volume}, ${options.path})`({
            mounts: [
              {
                volumeId: volume.volumeId,
                path: options.path,
                subpath: options.subpath,
                readOnly: options.readOnly,
              },
            ],
          });
        }
      }
      return {
        volume: { volumeId },
        path: options.path,
        subpath: options.subpath,
        readOnly: options.readOnly,
      } satisfies VolumeMount;
    }),
  ),
);

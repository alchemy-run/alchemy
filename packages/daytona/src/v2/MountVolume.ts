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
 * `CreateSandbox.create({ mounts })`. It holds no credential and mints no key.
 *
 * Daytona fixes a sandbox's mounts when it is created, so adding or removing
 * a mount on a sandbox program replaces the sandbox. Replacing a mounted
 * volume (e.g. renaming it) takes two deploys: the first replaces the volume
 * and fails with `SandboxMountsChanged`, and the next replaces the sandbox.
 * A sandbox with a volume mounted can't be paused or snapshotted, and a
 * bucket volume mounts only in an image with CA certificates
 * (`ca-certificates`); slim images such as `node:22-bookworm-slim` leave them
 * out and the sandbox fails to start.
 *
 * ### Mounting a Volume in a Sandbox Program
 * **Example:** Serve files from a persistent volume
 * ```typescript
 * import * as FileSystem from "effect/FileSystem";
 * import { Base } from "./images.ts";
 * import { Data } from "./volumes.ts";
 *
 * export default class App extends DaytonaV2.Sandbox<App>()(
 *   "App",
 *   { image: Base, main: import.meta.url },
 *   Effect.gen(function* () {
 *     const data = yield* DaytonaV2.MountVolume(Data, { path: "/data" });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         return yield* HttpServerResponse.json(yield* fs.readDirectory(data.path));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(DaytonaV2.MountVolumeLive)),
 * ) {}
 * ```
 *
 * ### Mounting a Volume in Runtime-Created Sandboxes
 * **Example:** A Worker that attaches a shared cache to every sandbox it creates
 * ```typescript
 * export const Cache = DaytonaV2.Volume("Cache", { sizeGib: 20 });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: resolves the volume ID at deploy
 *     const sandboxes = yield* DaytonaV2.CreateSandbox();
 *     const cache = yield* DaytonaV2.MountVolume(Cache, { path: "/cache" });
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const box = yield* sandboxes.create({ mounts: [cache] });
 *         return yield* HttpServerResponse.json({ sandboxId: box.sandboxId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(Layer.mergeAll(DaytonaV2.CreateSandboxHttp, DaytonaV2.MountVolumeLive)),
 *   ),
 * ) {}
 * ```
 *
 * **Example:** Mount a subdirectory read-only from a bucket volume
 * ```typescript
 * import { Models } from "./volumes.ts";
 *
 * // init: `readOnly` applies to bucket volumes only
 * const models = yield* DaytonaV2.MountVolume(Models, {
 *   path: "/models",
 *   subpath: "llama",
 *   readOnly: true,
 * });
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

export const MountVolume = Binding.Service<MountVolume>("DaytonaV2.MountVolume", {
  local: true,
});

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

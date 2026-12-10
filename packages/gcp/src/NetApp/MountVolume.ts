import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindMount } from "../internal/Mount.ts";
import type { MountedVolume } from "../Run/MountInMemoryVolume.ts";
import type { MountOption, Volume } from "./Volume.ts";

export interface MountVolumeOptions {
  /** Absolute path in the container the volume is mounted at, e.g. `/shared`. */
  path: string;
  /**
   * Mount the volume read-only.
   * @default false
   */
  readOnly?: boolean;
  /**
   * Subnetwork, in the host's region, the host reaches the volume's network
   * through.
   * @default the subnetwork named like the network (`default` on the default network)
   */
  subnetwork?: string;
}

/** The NFS server and export path of a volume's first NFS mount option. */
const nfsExport = (options: MountOption[]) => {
  const option =
    options.find((item) => (item.protocol ?? "").toUpperCase().startsWith("NFS")) ?? options[0];
  const full = option?.exportFull ?? "";
  const separator = full.indexOf(":");
  return separator > 0
    ? { server: full.slice(0, separator), path: full.slice(separator + 1) }
    : { server: option?.ipAddress ?? "", path: option?.export ?? "" };
};

/**
 * Mount a NetApp Volumes volume over NFS into the Cloud Run service, job or
 * worker pool this program runs in.
 *
 * NFS travels over the volume's VPC network: the host gets Direct VPC
 * egress on that network (private ranges only) and the second-generation
 * execution environment, unless it sets `vpcAccess` or
 * `executionEnvironment` itself. The volume's export policy must admit the
 * host's addresses.
 *
 * ### Mount a NetApp volume
 * **Example:** A service that serves files from a NetApp volume
 * ```typescript
 * export class Files extends GCP.Run.Service<Files>()(
 *   "Files",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const shared = yield* GCP.NetApp.MountVolume(yield* Shared, { path: "/shared", readOnly: true });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       fetch: fs.readDirectory(shared.path).pipe(
 *         Effect.flatMap((files) => HttpServerResponse.json(files)),
 *         Effect.orDie,
 *       ),
 *     };
 *   }).pipe(Effect.provide(GCP.NetApp.MountVolumeLive)),
 * ) {}
 * ```
 *
 * @binding
 * @category NetApp
 */
export interface MountVolume extends Binding.Service<
  MountVolume,
  "GCP.NetApp.MountVolume",
  (volume: Volume, options: MountVolumeOptions) => Effect.Effect<MountedVolume>
> {}

export const MountVolume = Binding.Service<MountVolume>("GCP.NetApp.MountVolume", {
  local: true,
});

/**
 * {@link MountVolume}: attaches an NFS volume for the NetApp volume's export
 * to the host at deploy time; at runtime it returns the mount path.
 *
 * @layer
 * @provides GCP.NetApp.MountVolume
 * @category NetApp
 */
export const MountVolumeLive = Layer.succeed(
  MountVolume,
  Effect.fn("GCP.NetApp.MountVolume")(function* (volume: Volume, options: MountVolumeOptions) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* bindMount({
        binding: "GCP.NetApp.MountVolume",
        target: volume,
        volume: {
          source: {
            nfs: {
              server: Output.map(volume.mountOptions, (options) => nfsExport(options).server),
              path: Output.map(volume.mountOptions, (options) => nfsExport(options).path),
              readOnly: options.readOnly,
            },
          },
          mountPath: options.path,
          network: Output.map(volume.network, (network) => network ?? ""),
          subnetwork: options.subnetwork,
        },
      });
    }
    return { path: options.path };
  }),
);

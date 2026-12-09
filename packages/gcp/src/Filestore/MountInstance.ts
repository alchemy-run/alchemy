import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindMount } from "../internal/Mount.ts";
import type { MountedVolume } from "../Run/MountInMemoryVolume.ts";
import type { Instance } from "./Instance.ts";

export interface MountInstanceOptions {
  /** Absolute path in the container the share is mounted at, e.g. `/shared`. */
  path: string;
  /**
   * File share to mount.
   * @default the instance's first file share
   */
  fileShare?: string;
  /**
   * Mount the share read-only.
   * @default false
   */
  readOnly?: boolean;
  /**
   * Subnetwork, in the host's region, the host reaches the instance's
   * network through.
   * @default the subnetwork named like the network (`default` on the default network)
   */
  subnetwork?: string;
}

/**
 * Mount a Filestore instance's file share over NFS into the Cloud Run
 * service, job or worker pool this program runs in.
 *
 * NFS travels over the instance's VPC network: the host gets Direct VPC
 * egress on that network (private ranges only) and the second-generation
 * execution environment, unless it sets `vpcAccess` or
 * `executionEnvironment` itself. Filestore has no per-share IAM; the
 * network is what admits the host.
 *
 * ### Mount a file share
 * **Example:** A job that writes to a shared NFS volume
 * ```typescript
 * export class Render extends GCP.Run.Job<Render>()(
 *   "Render",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const shared = yield* GCP.Filestore.MountInstance(yield* Nfs, { path: "/shared" });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       run: fs.writeFileString(`${shared.path}/done`, "1").pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(GCP.Filestore.MountInstanceLive)),
 * ) {}
 * ```
 *
 * @binding
 * @category Filestore
 */
export interface MountInstance extends Binding.Service<
  MountInstance,
  "GCP.Filestore.MountInstance",
  (instance: Instance, options: MountInstanceOptions) => Effect.Effect<MountedVolume>
> {}

export const MountInstance = Binding.Service<MountInstance>("GCP.Filestore.MountInstance", {
  local: true,
});

/**
 * {@link MountInstance}: attaches an NFS volume for the instance's share to
 * the host at deploy time; at runtime it returns the mount path.
 *
 * @layer
 * @provides GCP.Filestore.MountInstance
 * @category Filestore
 */
export const MountInstanceLive = Layer.succeed(
  MountInstance,
  Effect.fn("GCP.Filestore.MountInstance")(function* (
    instance: Instance,
    options: MountInstanceOptions,
  ) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* bindMount({
        binding: "GCP.Filestore.MountInstance",
        target: instance,
        volume: {
          source: {
            nfs: {
              server: Output.map(
                instance.networks,
                (networks) => networks[0]?.ipAddresses[0] ?? "",
              ),
              path: Output.map(
                instance.fileShares,
                (shares) => `/${options.fileShare ?? shares[0]?.name ?? ""}`,
              ),
              readOnly: options.readOnly,
            },
          },
          mountPath: options.path,
          network: Output.map(instance.networks, (networks) => networks[0]?.network ?? ""),
          subnetwork: options.subnetwork,
        },
      });
    }
    return { path: options.path };
  }),
);

import * as Daytona from "@alchemy.run/daytona";

/**
 * The stack-owned volume the volumes host mounts. A Daytona-managed bucket:
 * bucket volumes need no plan feature, while disk volumes need `disk_volumes`.
 */
export const SharedBucket = Daytona.Volume("VolumesBucket", { type: "bucket" });

/** Where `MountVolume` mounts {@link SharedBucket}, in the host and in the sandboxes it creates. */
export const MOUNT_PATH = "/data";

/**
 * The host's image. Mounting a bucket volume needs the image's CA trust store
 * (`ca-certificates`), which `node:*-slim` images leave out: a sandbox on one
 * fails to start. The full Debian image ships it.
 */
export const NodeWithCaImage = Daytona.Image("NodeWithCa", { image: "node:22-bookworm" });

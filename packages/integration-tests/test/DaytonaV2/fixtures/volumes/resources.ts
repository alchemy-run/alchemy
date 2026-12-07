import * as DaytonaV2 from "@alchemy.run/daytona/v2";

/**
 * The stack-owned volume the volumes host mounts. A Daytona-managed bucket:
 * bucket volumes need no plan feature, while disk volumes need `disk_volumes`.
 */
export const SharedBucket = DaytonaV2.Volume("VolumesBucket", { type: "bucket" });

/** Where `MountVolume` mounts {@link SharedBucket}, in the host and in the sandboxes it creates. */
export const MOUNT_PATH = "/data";

/**
 * The host's image. Mounting a bucket volume needs the image's CA trust store
 * (`ca-certificates`), which `node:*-slim` images leave out: a sandbox on one
 * fails to start. The full Debian image ships it.
 */
export const NodeWithCaImage = DaytonaV2.Image("NodeWithCa", { image: "node:22-bookworm" });

import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import { CAPACITY_REGION } from "../../zones.ts";

/**
 * {@link ./mount-job.ts}'s job after its program stopped mounting the
 * share: deploying it must remove the NFS volume and the VPC egress the
 * mount added. Deployed from {@link ../Bindings.test.ts}.
 */
export default class FilestoreMountJobUnmounted extends GCP.Run.Job<FilestoreMountJobUnmounted>()(
  "FilestoreMountJob",
  { main: import.meta.url, location: CAPACITY_REGION },
  Effect.succeed({ run: Effect.void }),
) {}

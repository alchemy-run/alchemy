import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";

/**
 * {@link ./job.ts}'s `MarkerJob` after its program stopped mounting
 * anything: deploying it over `MarkerJob` must remove the bound volumes.
 * Deployed from {@link ../Job.test.ts}.
 */
export default class MarkerJobUnmounted extends GCP.Run.Job<MarkerJobUnmounted>()(
  "MarkerJob",
  {
    main: import.meta.url,
    location: "us-central1",
  },
  Effect.succeed({ run: Effect.void }),
) {}

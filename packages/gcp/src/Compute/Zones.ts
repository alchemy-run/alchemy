import * as compute from "@distilled.cloud/gcp/compute_v1";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type { Credentials } from "../Credentials.ts";
import { GcpEnvironment, type GcpProjectMissing } from "../Environment.ts";

/**
 * The zones of a Compute Engine region, sorted by name, as GCP lists them.
 * Regions don't all have an `-a` zone (`europe-west1` has `-b`, `-c` and
 * `-d`), so a default that spreads instances across zones should read them
 * rather than assume their names.
 *
 * Reads the region with the ambient credentials, in the ambient project.
 *
 * **Example:** Spread instances across the region's zones
 * ```typescript
 * const [first, second] = yield* GCP.Compute.regionZones("europe-west1");
 * ```
 *
 * @param region The region. Defaults to the ambient region.
 */
export const regionZones = (
  region?: string,
): Effect.Effect<
  string[],
  GcpProjectMissing | compute.GetRegionsError,
  GcpEnvironment | Credentials | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const env = yield* GcpEnvironment.current;
    const name = region ?? env.region;
    // Only the zones: the quotas the region carries can be unavailable.
    const found = yield* compute.getRegions({
      project: env.project,
      region: name,
      fields: "zones",
    });
    return (found.zones ?? []).map((zone) => zone.slice(zone.lastIndexOf("/") + 1)).sort();
  });

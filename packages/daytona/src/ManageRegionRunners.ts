import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { pick, scopeModule, type ScopedModule } from "./internal/Scoped.ts";
import type { Region } from "./Region.ts";

const RUNNER_OPS = [
  "listRegionRunners",
  "getRegionRunner",
  "cordonRegionRunner",
  "uncordonRegionRunner",
  "deleteRegionRunner",
] as const;

type RunnerOps = Pick<typeof regions, (typeof RUNNER_OPS)[number]>;

/** `org_id` and `region_id` are filled in from the bound {@link Region}. */
type RegionFixed = "org_id" | "region_id";

export interface ManageRegionRunnersClient extends ScopedModule<RunnerOps, RegionFixed> {
  /** The region whose runners this client manages. */
  readonly regionId: Effect.Effect<string, never, RuntimeContext>;
}

/**
 * Manage the runners enrolled in a private {@link Region} from any runtime
 * host: list them, cordon one so it takes no new sandboxes (its running
 * ones keep running), uncordon it, or remove it from the region.
 *
 * Runners enroll themselves with a {@link RegionRegistrationToken}, so they
 * aren't resources of the stack; this binding is how a host drains and
 * retires them, for example during a node pool upgrade.
 *
 * Mints an {@link OrgApiKey} for the host with `read:runners`,
 * `write:runners` and `delete:runners`, bound into the host's env as
 * `Redacted`. Minting the organization key needs a signed-in Daytona session
 * at deploy.
 *
 * ### Draining a Runner
 * **Example:** Cordon every runner on a node that is being replaced
 * ```typescript
 * import { PrivateUs } from "./regions.ts";
 *
 * // init
 * const runners = yield* Daytona.ManageRegionRunners(PrivateUs);
 * // runtime
 * const { runners: all } = yield* runners.listRegionRunners();
 * for (const runner of all.filter((r) => r.node_name.startsWith("node-7"))) {
 *   yield* runners.cordonRegionRunner({ runner_id: runner.id });
 * }
 * ```
 *
 * @binding
 * @product Region
 */
export interface ManageRegionRunners extends Binding.Service<
  ManageRegionRunners,
  "Daytona.ManageRegionRunners",
  (region: Region) => Effect.Effect<ManageRegionRunnersClient>
> {}

export const ManageRegionRunners = Binding.Service<ManageRegionRunners>(
  "Daytona.ManageRegionRunners",
);

/** {@link ManageRegionRunners} over Daytona's HTTP API; works on any host. */
export const ManageRegionRunnersHttp = Layer.effect(
  ManageRegionRunners,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* (region: Region) {
      const key = yield* bind`${region}Runners`({
        orgPermissions: ["read:runners", "write:runners", "delete:runners"],
      });
      const authorize = withCredentials(key);
      const regionId = yield* region.regionId;
      const fixed = Effect.all({ org_id: key.orgId, region_id: regionId });
      return {
        ...scopeModule<RunnerOps, RegionFixed>(pick(regions, RUNNER_OPS), fixed, authorize),
        regionId,
      } satisfies ManageRegionRunnersClient;
    });
  }),
);

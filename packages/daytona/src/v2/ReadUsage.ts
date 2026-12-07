import * as catalog from "@distilled.cloud/daytona/v2/catalog";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as usage from "@distilled.cloud/daytona/v2/usage";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeProjectAccess } from "./DaytonaBindings.ts";
import { pick, scopeModule, type ScopedModule } from "./internal/Scoped.ts";

// Strictly project-API-key (`api_key`) supported read operations per Daytona v2 OpenAPI.
const ORG_LIMITS_OPS = ["getOrgLimits"] as const;
const PUBLIC_REGION_OPS = ["listRegions"] as const;

type OrgLimitsOps = Pick<typeof organizations, (typeof ORG_LIMITS_OPS)[number]>;
type PublicRegionOps = Pick<typeof regions, (typeof PUBLIC_REGION_OPS)[number]>;

export interface ReadUsageClient
  extends
    ScopedModule<typeof usage, never>,
    ScopedModule<OrgLimitsOps, never>,
    ScopedModule<PublicRegionOps, never> {
  /** Public compute catalog (classes, tiers, sizes). */
  readonly catalog: ScopedModule<typeof catalog, never>;
  /** The project ID this client inspects. */
  readonly projectId: Effect.Effect<string, never, RuntimeContext>;
  /** The organization ID this client belongs to, when known. */
  readonly orgId: Effect.Effect<string | undefined, never, RuntimeContext>;
}

/**
 * Read Daytona v2 sandbox usage, spending budgets, organization limits,
 * public regions, and compute catalog from any runtime host.
 *
 * Mints a least-privilege {@link ProjectApiKey} with `read:spending`,
 * `read:sandboxes`, and `read:limits`.
 *
 * ### Checking Project Budget and Regions
 * **Example:** Inspect current spend and available compute regions
 * ```typescript
 * const metrics = yield* DaytonaV2.ReadUsage();
 * const budget = yield* metrics.getUsageBudget();
 * const available = yield* metrics.listRegions();
 * ```
 *
 * @binding
 * @product Usage
 */
export interface ReadUsage extends Binding.Service<
  ReadUsage,
  "DaytonaV2.ReadUsage",
  () => Effect.Effect<ReadUsageClient>
> {}

export const ReadUsage = Binding.Service<ReadUsage>("DaytonaV2.ReadUsage");

/** {@link ReadUsage} over Daytona v2's HTTP API; works on any host. */
export const ReadUsageHttp = Layer.effect(
  ReadUsage,
  Effect.gen(function* () {
    const access = yield* makeProjectAccess;
    return Effect.fn(function* () {
      const { authorize, projectId, orgId } = yield* access("ReadUsage", [
        "read:spending",
        "read:sandboxes",
        "read:limits",
      ]);
      return {
        ...scopeModule<typeof usage, never>(usage, {}, authorize),
        ...scopeModule<OrgLimitsOps, never>(pick(organizations, ORG_LIMITS_OPS), {}, authorize),
        ...scopeModule<PublicRegionOps, never>(pick(regions, PUBLIC_REGION_OPS), {}, authorize),
        catalog: scopeModule<typeof catalog, never>(catalog, {}, authorize),
        projectId,
        orgId,
      } satisfies ReadUsageClient;
    });
  }),
);

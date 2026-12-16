import * as catalog from "@distilled.cloud/daytona/v2/catalog";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as usage from "@distilled.cloud/daytona/v2/usage";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { pick, scopeModule, type ScopedModule } from "./internal/Scoped.ts";

// Strictly project-API-key (`api_key`) supported read operations per Daytona OpenAPI.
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
 * Read Daytona sandbox usage, spending budgets, organization limits,
 * public regions, and compute catalog from any runtime host.
 *
 * Mints a {@link ProjectApiKey} for the host with `read:spending`,
 * `read:sandboxes`, and `read:limits`, bound into the host's env as
 * `Redacted`. Daytona signs no workload identity a host could federate
 * with, so a key is the only way in, and its permissions are project-wide
 * (Daytona keys can't be scoped to single resources).
 *
 * ### Checking Project Budget and Regions
 * **Example:** A Worker that reports spend and available compute regions
 * ```typescript
 * export default class Usage extends Cloudflare.Worker<Usage>()(
 *   "Usage",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const metrics = yield* Daytona.ReadUsage();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const budget = yield* metrics.getUsageBudget();
 *         const available = yield* metrics.listRegions();
 *         return yield* HttpServerResponse.json({ spentCents: budget.spent_cents, available });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.ReadUsageHttp)),
 * ) {}
 * ```
 *
 * ### Sandbox Usage and Limits
 * **Example:** Read one sandbox's CPU and memory, and the organization's limits
 * ```typescript
 * // init
 * const metrics = yield* Daytona.ReadUsage();
 * // runtime
 * const sandboxId = "sbx_123";
 * const sample = yield* metrics.getSandboxUsage({ sandbox_id: sandboxId });
 * const orgId = yield* metrics.orgId;
 * const limits = orgId === undefined ? undefined : yield* metrics.getOrgLimits({ org_id: orgId });
 * ```
 *
 * @binding
 * @product Usage
 */
export interface ReadUsage extends Binding.Service<
  ReadUsage,
  "Daytona.ReadUsage",
  () => Effect.Effect<ReadUsageClient>
> {}

export const ReadUsage = Binding.Service<ReadUsage>("Daytona.ReadUsage");

/** {@link ReadUsage} over Daytona's HTTP API; works on any host. */
export const ReadUsageHttp = Layer.effect(
  ReadUsage,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* () {
      const key = yield* bind`ReadUsage`({
        permissions: ["read:spending", "read:sandboxes", "read:limits"],
      });
      const authorize = withCredentials(key);
      return {
        ...scopeModule<typeof usage, never>(usage, {}, authorize),
        ...scopeModule<OrgLimitsOps, never>(pick(organizations, ORG_LIMITS_OPS), {}, authorize),
        ...scopeModule<PublicRegionOps, never>(pick(regions, PUBLIC_REGION_OPS), {}, authorize),
        catalog: scopeModule<typeof catalog, never>(catalog, {}, authorize),
        projectId: key.projectId,
        orgId: key.orgId,
      } satisfies ReadUsageClient;
    });
  }),
);

import * as billing from "@distilled.cloud/daytona/v2/billing";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as roles from "@distilled.cloud/daytona/v2/roles";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { pick, scopeModule, type OrganizationFixed, type ScopedModule } from "./internal/Scoped.ts";

// Strictly limited to read-only endpoints that accept `org_key` authentication
// in Daytona's OpenAPI specification.
const BILLING_READ_OPS = ["listRegionMultipliers"] as const;
const ORG_REGION_READ_OPS = [
  "listOrganizationRegions",
  "getOrganizationRegion",
  "getOrganizationRegionInstallation",
  "listParentRegions",
  "listRegionRunners",
  "getRegionRunner",
] as const;
const ROLE_READ_OPS = ["listPermissions", "listRoles"] as const;

type BillingReadOps = Pick<typeof billing, (typeof BILLING_READ_OPS)[number]>;
type OrgRegionReadOps = Pick<typeof regions, (typeof ORG_REGION_READ_OPS)[number]>;
type RoleReadOps = Pick<typeof roles, (typeof ROLE_READ_OPS)[number]>;

export interface ReadOrganizationClient
  extends
    ScopedModule<BillingReadOps, OrganizationFixed>,
    ScopedModule<OrgRegionReadOps, OrganizationFixed>,
    ScopedModule<RoleReadOps, never> {
  /** The organization ID this client reads. */
  readonly orgId: Effect.Effect<string, never, RuntimeContext>;
}

/**
 * Read organization-scoped Daytona metadata (region billing multipliers,
 * private regions, runners, roles, and permissions) from any runtime host.
 * The audit log has its own binding, {@link ReadAuditLogs}.
 *
 * Mints an {@link OrgApiKey} for the host with `read:billing`,
 * `read:regions`, and `read:runners`, bound into the host's
 * env as `Redacted`. Daytona signs no workload identity a host could
 * federate with, so a key is the only way in. For project-key reads (`catalog`,
 * public `listRegions`, `getOrgLimits`, sandbox usage & budgets), use
 * {@link ReadUsage}.
 *
 * Minting the organization key needs a signed-in Daytona session at
 * deploy.
 *
 * ### Reading Private Regions
 * **Example:** A Worker that returns the organization's private regions
 * ```typescript
 * export default class Regions extends Cloudflare.Worker<Regions>()(
 *   "Regions",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: mints the host's organization API key at deploy
 *     const org = yield* Daytona.ReadOrganization();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const regions = yield* org.listOrganizationRegions();
 *         return yield* HttpServerResponse.json(regions);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.ReadOrganizationHttp)),
 * ) {}
 * ```
 *
 * ### Roles and Permissions
 * **Example:** List the organization's roles
 * ```typescript
 * // init
 * const org = yield* Daytona.ReadOrganization();
 * // runtime
 * const { roles } = yield* org.listRoles({});
 * const permissions = yield* org.listPermissions({});
 * ```
 *
 * @binding
 * @product Organization
 */
export interface ReadOrganization extends Binding.Service<
  ReadOrganization,
  "Daytona.ReadOrganization",
  () => Effect.Effect<ReadOrganizationClient>
> {}

export const ReadOrganization = Binding.Service<ReadOrganization>("Daytona.ReadOrganization");

/** {@link ReadOrganization} over Daytona's HTTP API; works on any host. */
export const ReadOrganizationHttp = Layer.effect(
  ReadOrganization,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* () {
      const key = yield* bind`ReadOrg`({
        orgPermissions: ["read:billing", "read:regions", "read:runners"],
      });
      const authorize = withCredentials(key);
      const fixed = Effect.map(key.orgId, (org_id) => ({ org_id }));
      return {
        ...scopeModule<BillingReadOps, OrganizationFixed>(
          pick(billing, BILLING_READ_OPS),
          fixed,
          authorize,
        ),
        ...scopeModule<OrgRegionReadOps, OrganizationFixed>(
          pick(regions, ORG_REGION_READ_OPS),
          fixed,
          authorize,
        ),
        ...scopeModule<RoleReadOps, never>(pick(roles, ROLE_READ_OPS), {}, authorize),
        orgId: key.orgId,
      } satisfies ReadOrganizationClient;
    });
  }),
);

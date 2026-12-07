import * as audit from "@distilled.cloud/daytona/v2/audit";
import * as billing from "@distilled.cloud/daytona/v2/billing";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as roles from "@distilled.cloud/daytona/v2/roles";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { pick, scopeModule, type OrganizationFixed, type ScopedModule } from "./internal/Scoped.ts";

// Strictly limited to read-only endpoints that accept `org_key` authentication
// in Daytona v2's OpenAPI specification.
const ORG_AUDIT_OPS = ["listAuditLogs"] as const;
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

type OrgAuditOps = Pick<typeof organizations, (typeof ORG_AUDIT_OPS)[number]>;
type BillingReadOps = Pick<typeof billing, (typeof BILLING_READ_OPS)[number]>;
type OrgRegionReadOps = Pick<typeof regions, (typeof ORG_REGION_READ_OPS)[number]>;
type RoleReadOps = Pick<typeof roles, (typeof ROLE_READ_OPS)[number]>;

export interface ReadOrganizationClient
  extends
    ScopedModule<OrgAuditOps, OrganizationFixed>,
    ScopedModule<BillingReadOps, OrganizationFixed>,
    ScopedModule<OrgRegionReadOps, OrganizationFixed>,
    ScopedModule<RoleReadOps, never>,
    ScopedModule<typeof audit, never> {
  /** The organization ID this client reads. */
  readonly orgId: Effect.Effect<string, never, RuntimeContext>;
}

/**
 * Read organization-scoped Daytona v2 telemetry and infrastructure metadata
 * (audit logs & action vocabulary, region billing multipliers, private
 * regions, runners, roles, and permissions) from any runtime host.
 *
 * Mints an {@link OrgApiKey} for the host with `read:audit`,
 * `read:billing`, `read:regions`, and `read:runners`, bound into the host's
 * env as `Redacted`. Daytona v2 signs no workload identity a host could
 * federate with, so a key is the only way in. For project-key reads (`catalog`,
 * public `listRegions`, `getOrgLimits`, sandbox usage & budgets), use
 * {@link ReadUsage}.
 *
 * Minting the organization key needs a signed-in Daytona v2 session at
 * deploy.
 *
 * ### Reading Audit Logs and Private Regions
 * **Example:** A Worker that returns recent organization audit events
 * ```typescript
 * export default class Audit extends Cloudflare.Worker<Audit>()(
 *   "Audit",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: mints the host's organization API key at deploy
 *     const org = yield* DaytonaV2.ReadOrganization();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const logs = yield* org.listAuditLogs({ limit: 20 });
 *         const regions = yield* org.listOrganizationRegions();
 *         return yield* HttpServerResponse.json({ logs, regions });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(DaytonaV2.ReadOrganizationHttp)),
 * ) {}
 * ```
 *
 * ### Roles and Permissions
 * **Example:** List the organization's roles
 * ```typescript
 * // init
 * const org = yield* DaytonaV2.ReadOrganization();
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
  "DaytonaV2.ReadOrganization",
  () => Effect.Effect<ReadOrganizationClient>
> {}

export const ReadOrganization = Binding.Service<ReadOrganization>("DaytonaV2.ReadOrganization");

/** {@link ReadOrganization} over Daytona v2's HTTP API; works on any host. */
export const ReadOrganizationHttp = Layer.effect(
  ReadOrganization,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* () {
      const key = yield* bind`ReadOrg`({
        orgPermissions: ["read:audit", "read:billing", "read:regions", "read:runners"],
      });
      const authorize = withCredentials(key);
      const fixed = Effect.map(key.orgId, (org_id) => ({ org_id }));
      return {
        ...scopeModule<OrgAuditOps, OrganizationFixed>(
          pick(organizations, ORG_AUDIT_OPS),
          fixed,
          authorize,
        ),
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
        ...scopeModule<typeof audit, never>(audit, {}, authorize),
        orgId: key.orgId,
      } satisfies ReadOrganizationClient;
    });
  }),
);

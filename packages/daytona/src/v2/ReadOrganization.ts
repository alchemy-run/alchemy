import * as audit from "@distilled.cloud/daytona/v2/audit";
import * as billing from "@distilled.cloud/daytona/v2/billing";
import type { Credentials } from "@distilled.cloud/daytona/v2/Credentials";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import * as roles from "@distilled.cloud/daytona/v2/roles";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { fromRuntimeConfig } from "./Credentials.ts";
import { pick, scopeModule, type OrganizationFixed, type ScopedModule } from "./internal/Scoped.ts";
import { OrgApiKey } from "./OrgApiKey.ts";

/**
 * Organization-scoped runtime access, backed by a least-privilege
 * {@link OrgApiKey}.
 */
interface DaytonaV2OrgAccess {
  readonly authorize: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;
  readonly orgId: Effect.Effect<string, never, RuntimeContext>;
}

/**
 * Resolve once when an org-scoped binding's layer is built: mints (at deploy)
 * and reads back (at runtime) a least-privilege {@link OrgApiKey}.
 */
const makeOrgAccess = Effect.gen(function* () {
  const Key = yield* OrgApiKey;
  return Effect.fn(function* (purpose: string, permissions: string[]) {
    const host = yield* Binding.Host;
    const key = yield* Key(`${host?.LogicalId ?? ""}${purpose}OrgApiKey`, { permissions });
    const token = yield* key.token;
    const apiBaseUrl = yield* key.apiBaseUrl;
    const orgId = yield* key.orgId;

    const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const base = yield* apiBaseUrl;
        const creds = fromRuntimeConfig({
          token: yield* token,
          apiBaseUrl: base,
          toolboxBaseUrl: `${base.replace(/\/+$/, "")}/toolbox`,
        });
        return yield* effect.pipe(Effect.provide(Layer.mergeAll(creds, FetchHttpClient.layer)));
      });

    return {
      authorize,
      orgId,
    } satisfies DaytonaV2OrgAccess;
  });
});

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
 * Mints a least-privilege {@link OrgApiKey} with `read:audit`, `read:billing`,
 * `read:regions`, and `read:runners`. For project-key reads (`catalog`,
 * public `listRegions`, `getOrgLimits`, sandbox usage & budgets), use
 * {@link ReadUsage}.
 *
 * ### Reading Audit Logs and Private Regions
 * **Example:** Query recent organization audit events from a Worker
 * ```typescript
 * const org = yield* DaytonaV2.ReadOrganization();
 * const logs = yield* org.listAuditLogs({ limit: 20 });
 * const regions = yield* org.listOrganizationRegions();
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
    const access = yield* makeOrgAccess;
    return Effect.fn(function* () {
      const { authorize, orgId } = yield* access("ReadOrg", [
        "read:audit",
        "read:billing",
        "read:regions",
        "read:runners",
      ]);
      const fixed = Effect.map(orgId, (org_id) => ({ org_id }));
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
        orgId,
      } satisfies ReadOrganizationClient;
    });
  }),
);

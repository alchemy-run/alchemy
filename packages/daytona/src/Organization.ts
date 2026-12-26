import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { withControlPlaneAuth } from "./internal/Context.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { toSeconds } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationProps {
  /** Organization name (max 64 chars). If omitted, generated from stack, stage, and logical ID. Updated in place. */
  name?: string;
  /** Maximum sandbox timeout cap for the organization (`null` clears to plan/platform max). Updated in place. */
  maxSandboxTimeout?: Duration.Input | null;
  /**
   * Disable the preview warning page for every sandbox preview. Updated in
   * place. Needs the plan's `preview_warning_opt_out` entitlement; without it
   * the deploy fails with `EntitlementRequired`.
   */
  previewWarningDisabled?: boolean;
  /** Disable audit log capture for the organization. Updated in place. */
  auditDisabled?: boolean;
  /** Whether macOS sandbox creates automatically reserve Macs when none are available. Updated in place. */
  macosAutoReserve?: boolean;
  /** Maximum auto-created Mac reservations held at once. Updated in place. */
  macosAutoReserveMaxReservations?: number;
}

export interface OrganizationAttributes {
  /** Organization ID. */
  orgId: string;
  /** Organization name. */
  name: string;
  /** Whether this is a personal organization. */
  personal: boolean;
  /** Organization data policy (`standard` or `zdr`). */
  dataPolicy: organizations.DataPolicy | undefined;
  /** Organization cap on sandbox timeout in seconds, or `undefined` when unset. */
  maxSandboxTimeoutSeconds: number | undefined;
  /** Whether sandbox previews skip the warning page. */
  previewWarningDisabled: boolean;
  /** When the organization was created. */
  createdAt: string;
  /** When the organization was last updated. */
  updatedAt: string;
  /**
   * Entitlement keys the organization has (`audit_log_query`,
   * `gpu_sandboxes`, …), or `undefined` when the deployer may not read them.
   */
  entitlements: string[] | undefined;
  /** Feature flags enabled for the organization, or `undefined` when unreadable. */
  featureFlags: string[] | undefined;
  /**
   * Single sign-on connections, configured in the Daytona portal (the API
   * can't create one), or `undefined` when the deployer may not read them
   * or the plan has no single sign-on.
   */
  ssoConnections:
    | { id: string; name: string; type: string; status: string; domains: string[] }[]
    | undefined;
}

export type Organization = Resource<
  "Daytona.Organizations.Organization",
  OrganizationProps,
  OrganizationAttributes,
  never,
  Providers,
  OrganizationLookup
>;

/** Props for {@link Organization.lookup}: find an organization by ID. */
export interface OrganizationLookup {
  /** Organization ID. */
  id: string;
}

/**
 * A Daytona organization and its account-wide settings (sandbox timeout
 * cap, preview warning opt-out, audit capture toggle, and macOS auto-reserve
 * settings).
 *
 * ### Creating an Organization
 * **Example:** Dedicated team organization
 * ```typescript
 * export const Team = Daytona.Organization("Team", {
 *   name: "acme-platform",
 *   maxSandboxTimeout: "4 hours",
 * });
 * ```
 *
 * ### Looking up an Existing Organization
 * **Example:** Reference an organization managed outside this stack
 * ```typescript
 * const org = Daytona.Organization.lookup({ id: "org_123" });
 * ```
 *
 * @resource
 * @product Organization
 */
export const Organization = Resource<Organization>("Daytona.Organizations.Organization");

type OrganizationFacts = Pick<
  OrganizationAttributes,
  "entitlements" | "featureFlags" | "ssoConnections"
>;

const toAttributes = (
  o: organizations.Organization,
  facts: OrganizationFacts,
): OrganizationAttributes => ({
  orgId: o.id,
  name: o.name,
  personal: o.personal,
  dataPolicy: o.data_policy,
  maxSandboxTimeoutSeconds: o.max_sandbox_timeout_seconds ?? undefined,
  previewWarningDisabled: o.preview_warning_disabled,
  createdAt: o.created_at,
  updatedAt: o.updated_at,
  ...facts,
});

const cpAuth = withControlPlaneAuth("Daytona.Organizations.Organization");

const getOrg = (orgId: string) =>
  cpAuth(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

const enabledKeys = (map: { readonly [key: string]: boolean | undefined }) =>
  Object.entries(map)
    .filter(([, on]) => on === true)
    .map(([key]) => key)
    .sort();

/**
 * Read-only facts Daytona serves only to a signed-in member: what the
 * organization is entitled to, its feature flags, and its SSO connections.
 * A member who may not read one, or an organization whose plan lacks single
 * sign-on, gets `undefined` for it.
 */
const organizationFacts = Effect.fn(function* (orgId: string) {
  const entitlements = yield* cpAuth(organizations.getOrgEntitlements({ org_id: orgId })).pipe(
    Effect.map((e) => enabledKeys(e.entitlements)),
    Effect.catchTag("Forbidden", () => Effect.undefined),
  );
  const featureFlags = yield* cpAuth(organizations.getOrgFeatureFlags({ org_id: orgId })).pipe(
    Effect.map((f) => enabledKeys(f.flags)),
    Effect.catchTag("Forbidden", () => Effect.undefined),
  );
  const ssoConnections = yield* cpAuth(
    organizations.listSsoConnections.items({ org_id: orgId }).pipe(Stream.runCollect),
  ).pipe(
    Effect.map((all) =>
      Array.from(all).map((c) => ({
        id: c.id,
        name: c.name,
        type: c.connection_type,
        status: c.status,
        domains: [...c.domains],
      })),
    ),
    // A plan without single sign-on has no connections to report.
    Effect.catchTag(["Forbidden", "EntitlementRequired"], () => Effect.undefined),
  );
  return { entitlements, featureFlags, ssoConnections } satisfies OrganizationFacts;
});

/** Multiple Daytona organizations share the same display name. */
export class AmbiguousOrganizationName extends Data.TaggedError(
  "Daytona.AmbiguousOrganizationName",
)<{
  readonly organizationName: string;
  readonly count: number;
}> {
  override get message() {
    return `Found ${this.count} Daytona organizations named ${JSON.stringify(this.organizationName)}; look up or adopt by organization ID`;
  }
}

const findOrgByName = Effect.fn(function* (name: string) {
  const matches = yield* cpAuth(
    organizations.listOrgs.items({}).pipe(
      Stream.filter((o) => o.name === name),
      Stream.take(2),
      Stream.runCollect,
    ),
  );
  const arr = Array.from(matches);
  if (arr.length > 1) {
    return yield* new AmbiguousOrganizationName({ organizationName: name, count: arr.length });
  }
  return arr[0];
});

export const OrganizationProvider = () =>
  Provider.effect(
    Organization,
    Effect.succeed({
      stables: ["orgId", "personal", "createdAt"],
      nuke: { skip: true },
      lookup: Effect.fn(function* ({ id }) {
        const found = yield* getOrg(id);
        return found === undefined
          ? undefined
          : toAttributes(found, yield* organizationFacts(found.id));
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const name = yield* resolveName(id, olds?.name, output?.name, 64);
        const byId = output ? yield* getOrg(output.orgId) : undefined;
        const found = byId ?? (yield* findOrgByName(name));
        if (found === undefined) return undefined;
        const attrs = toAttributes(found, yield* organizationFacts(found.id));
        const isSameId = output !== undefined && found.id === output.orgId;
        return (yield* isOwnedName(id, found.name, isSameId, 64))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "orgId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        const name = yield* resolveName(id, news.name, output?.name, 64);

        // Observe — reuse by saved/adopted ID, or by name only when generated by this stack.
        const byId = output ? yield* getOrg(output.orgId) : undefined;
        let current = byId;
        if (current === undefined && (yield* isOwnedName(id, name, false, 64))) {
          current = yield* findOrgByName(name);
        }

        // Ensure
        if (current === undefined) {
          current = yield* cpAuth(organizations.createOrg({ name }));
        }

        // Sync — name and max sandbox timeout
        const desiredTimeout =
          news.maxSandboxTimeout === undefined
            ? undefined
            : news.maxSandboxTimeout === null
              ? null
              : toSeconds(news.maxSandboxTimeout);
        const nameChanged = current.name !== name;
        const timeoutChanged =
          desiredTimeout !== undefined && desiredTimeout !== current.max_sandbox_timeout_seconds;
        if (nameChanged || timeoutChanged) {
          current = yield* cpAuth(
            organizations.updateOrg({
              org_id: current.id,
              name: nameChanged ? name : undefined,
              max_sandbox_timeout_seconds: timeoutChanged ? desiredTimeout : undefined,
            }),
          );
        }

        // Sync — preview warning
        if (
          news.previewWarningDisabled !== undefined &&
          news.previewWarningDisabled !== current.preview_warning_disabled
        ) {
          yield* cpAuth(
            organizations.updatePreviewWarning({
              org_id: current.id,
              disabled: news.previewWarningDisabled,
            }),
          );
          current = yield* cpAuth(organizations.getOrg({ org_id: current.id }));
        }

        // Sync — audit capture toggle
        if (news.auditDisabled !== undefined) {
          const observedAudit = yield* cpAuth(organizations.getAuditConfig({ org_id: current.id }));
          if (observedAudit.disabled !== news.auditDisabled) {
            yield* cpAuth(
              organizations.updateAuditConfig({
                org_id: current.id,
                disabled: news.auditDisabled,
              }),
            );
          }
        }

        // Sync — macOS auto-reserve settings
        if (
          news.macosAutoReserve !== undefined ||
          news.macosAutoReserveMaxReservations !== undefined
        ) {
          const observedMac = yield* cpAuth(organizations.getMacosSettings({ org_id: current.id }));
          const autoChanged =
            news.macosAutoReserve !== undefined &&
            news.macosAutoReserve !== observedMac.macos_auto_reserve;
          const maxChanged =
            news.macosAutoReserveMaxReservations !== undefined &&
            news.macosAutoReserveMaxReservations !==
              observedMac.macos_auto_reserve_max_reservations;
          if (autoChanged || maxChanged) {
            yield* cpAuth(
              organizations.updateMacosSettings({
                org_id: current.id,
                macos_auto_reserve: news.macosAutoReserve,
                macos_auto_reserve_max_reservations: news.macosAutoReserveMaxReservations,
              }),
            );
          }
        }

        return toAttributes(current, yield* organizationFacts(current.id));
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          organizations
            .deleteOrg({ org_id: output.orgId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );

import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { catchNotFound, sameStrings } from "./Util.ts";

/**
 * Properties for a custom WorkOS role scoped to one organization.
 * Unlike environment roles, custom roles are deletable through the API.
 */
export interface OrganizationRoleProps {
  /** Organization the role belongs to (an Organization id). Changing it replaces the role. */
  organizationId: string;
  /**
   * Role slug. Must carry the org- prefix. Optional: WorkOS generates
   * one from the name when omitted - but then adoption by slug is
   * impossible until the generated slug lands in state, so declare it
   * explicitly for managed roles. Changing it replaces the role.
   */
  slug?: string;
  /** Human-readable name. */
  name: string;
  /** Optional description. */
  description?: string;
  /**
   * Permission slugs to assign. When provided, reconciliation replaces
   * the role's permissions with exactly this list.
   */
  permissions?: readonly string[];
}

/** Output attributes of a deployed WorkOS organization role. */
export interface OrganizationRoleAttributes {
  /** Role id. */
  id: string;
  /** Organization the role belongs to. */
  organizationId: string;
  /** Role slug (org-...). */
  slug: string;
  /** Human-readable name. */
  name: string;
  /** Description when set. */
  description?: string;
  /** Permission slugs currently assigned to the role. */
  permissions: readonly string[];
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link OrganizationRole.lookup}: find a role by organization and slug. */
export interface OrganizationRoleLookup {
  /** Organization id. */
  organizationId: string;
  /** Role slug to find. */
  slug: string;
}

export type OrganizationRole = Resource<
  "WorkOS.OrganizationRole",
  OrganizationRoleProps,
  OrganizationRoleAttributes,
  never,
  Providers,
  OrganizationRoleLookup
>;

/**
 * A custom role defined inside one WorkOS organization: the per-tenant
 * counterpart of {@link Role} (environment roles). Slugs must start
 * with org-.
 *
 * ### Creating an Organization Role
 * **Example:** A billing admin inside one organization
 * ```typescript
 * yield* WorkOS.OrganizationRole("BillingAdmin", {
 *   organizationId: org.id,
 *   slug: "org-billing-admin",
 *   name: "Billing Admin",
 *   permissions: ["billing:read"],
 * });
 * ```
 *
 * @resource
 */
export const OrganizationRole = Resource<OrganizationRole>("WorkOS.OrganizationRole");

type ApiOrganizationRole = workos.GetAuthorizationOrganizationRolesControllerResponse;

const toAttributes = (
  api: ApiOrganizationRole,
  organizationId: string,
): OrganizationRoleAttributes => ({
  id: api.id,
  organizationId,
  slug: api.slug,
  name: api.name,
  ...(api.description != null ? { description: api.description } : {}),
  permissions: api.permissions ?? [],
  createdAt: api.created_at,
  updatedAt: api.updated_at,
});

const getBySlug = (organizationId: string, slug: string) =>
  catchNotFound(workos.GetAuthorizationOrganizationRolesController({ organizationId, slug }));

const readOrganizationRole = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: OrganizationRoleAttributes;
  olds?: Partial<OrganizationRoleProps>;
}) {
  const organizationId = output?.organizationId ?? olds?.organizationId;
  const slug = output?.slug ?? olds?.slug;
  if (!organizationId || !slug) return undefined;
  const found = yield* getBySlug(organizationId, slug);
  return found ? toAttributes(found, organizationId) : undefined;
});

export const OrganizationRoleProvider = () =>
  Provider.succeed(OrganizationRole, {
    stables: ["id", "slug", "organizationId"],

    read: readOrganizationRole,

    lookup: ({ organizationId, slug }) =>
      Effect.map(getBySlug(organizationId, slug), (found) =>
        found ? toAttributes(found, organizationId) : undefined,
      ),

    // Organization-scoped: no environment-wide enumeration from list(),
    // which receives no props.
    list: () => Effect.succeed([]),

    diff: ({ news, olds }) =>
      Effect.succeed(
        isResolved(news) &&
          olds &&
          ((olds.slug !== undefined && news.slug !== undefined && news.slug !== olds.slug) ||
            news.organizationId !== olds.organizationId)
          ? { action: "replace" as const }
          : undefined,
      ),

    reconcile: Effect.fn(function* ({ news, output }) {
      let existing: ApiOrganizationRole | undefined;
      if (output?.slug && output.slug === news.slug) {
        existing = yield* getBySlug(news.organizationId, output.slug);
      } else if (!output?.slug && news.slug !== undefined) {
        existing = yield* getBySlug(news.organizationId, news.slug);
      }

      if (!existing) {
        existing = yield* workos.CreateAuthorizationOrganizationRolesController({
          organizationId: news.organizationId,
          name: news.name,
          ...(news.slug !== undefined ? { slug: news.slug } : {}),
          ...(news.description !== undefined ? { description: news.description } : {}),
        });
      }

      const slug = existing.slug;
      const patch: { name?: string; description?: string } = {};
      if (existing.name !== news.name) patch.name = news.name;
      if (news.description !== undefined && existing.description !== news.description) {
        patch.description = news.description;
      }

      let current: ApiOrganizationRole = existing;
      if (Object.keys(patch).length > 0) {
        current = yield* workos.UpdateAuthorizationOrganizationRolesController({
          organizationId: news.organizationId,
          slug,
          ...patch,
        });
      }

      if (
        news.permissions !== undefined &&
        !sameStrings(current.permissions ?? [], news.permissions)
      ) {
        current = yield* workos.SetAuthorizationOrganizationRolePermissionsControllerPermissions({
          organizationId: news.organizationId,
          slug,
          permissions: [...news.permissions],
        });
      }

      return toAttributes(current, news.organizationId);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* catchNotFound(
        workos.DeleteAuthorizationOrganizationRolesController({
          organizationId: output.organizationId,
          slug: output.slug,
        }),
      );
    }),
  });

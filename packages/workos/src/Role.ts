import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { WorkosConflict } from "./Errors.ts";
import type { Providers } from "./Providers.ts";
import { catchNotFound, sameStrings } from "./Util.ts";

/**
 * Properties for creating or updating an environment-level WorkOS role.
 * The slug is the identity: changing it replaces the role.
 */
export interface RoleProps {
  /** Role slug, e.g. "editor". The identity of the role. */
  slug: string;
  /** Human-readable name. */
  name: string;
  /** Optional description. */
  description?: string;
  /**
   * Resource type slug the role applies to. Applied at creation; the
   * WorkOS update operation does not accept it, so later changes are
   * ignored rather than failing the deploy.
   */
  resourceTypeSlug?: string;
  /**
   * Permission slugs assigned to the role. When provided, reconciliation
   * replaces the role's permissions with exactly this list. When omitted,
   * existing permissions are left untouched.
   */
  permissions?: readonly string[];
}

/** Output attributes of a deployed WorkOS environment role. */
export interface RoleAttributes {
  /** Role id. */
  id: string;
  /** Role slug. */
  slug: string;
  /** Human-readable name. */
  name: string;
  /** Description when set. */
  description?: string;
  /** Permission slugs currently assigned to the role. */
  permissions: readonly string[];
  /** Resource type slug the role applies to. */
  resourceTypeSlug: string;
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link Role.lookup}: find an environment role by slug. */
export interface RoleLookup {
  /** Role slug to find. */
  slug: string;
}

export type Role = Resource<"WorkOS.Role", RoleProps, RoleAttributes, never, Providers, RoleLookup>;

/**
 * An environment-level WorkOS role: a named bundle of permissions
 * ("admin", "member", ...) assignable to organization memberships,
 * directory users, and SSO profiles in every organization.
 *
 * The WorkOS API has no delete endpoint for environment roles, so
 * destroying this resource stops managing the role and fails with
 * WorkosConflict: remove the resource to stop managing it, and delete
 * the role in the dashboard if needed.
 *
 * ### Creating a Role
 * **Example:** An editor role with two permissions
 * ```typescript
 * yield* WorkOS.Role("Editor", {
 *   slug: "editor",
 *   name: "Editor",
 *   permissions: ["posts:read", "posts:write"],
 * });
 * ```
 *
 * @resource
 */
export const Role = Resource<Role>("WorkOS.Role");

// The create/update/set-permissions responses and the get/list Role type
// all carry the same fields; accept the widest (all-optional) shape.
type ApiRole = workos.Role;

const toAttributes = (api: ApiRole): RoleAttributes => ({
  id: api.id ?? "",
  slug: api.slug ?? "",
  name: api.name ?? "",
  ...(api.description != null ? { description: api.description } : {}),
  permissions: api.permissions ?? [],
  resourceTypeSlug: api.resource_type_slug ?? "",
  createdAt: api.created_at ?? "",
  updatedAt: api.updated_at ?? "",
});

const getBySlug = (slug: string) => catchNotFound(workos.GetAuthorizationRolesController({ slug }));

const readRole = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: RoleAttributes;
  olds?: Partial<RoleProps>;
}) {
  const slug = output?.slug ?? olds?.slug;
  if (!slug) return undefined;
  const found = yield* getBySlug(slug);
  return found ? toAttributes(found) : undefined;
});

export const RoleProvider = () =>
  Provider.succeed(Role, {
    stables: ["id", "slug"],

    read: readRole,

    lookup: ({ slug }) =>
      Effect.map(getBySlug(slug), (found) => (found ? toAttributes(found) : undefined)),

    list: () =>
      Effect.map(workos.ListAuthorizationRolesController({}), (page) =>
        (page.data ?? []).map(toAttributes),
      ),

    diff: ({ news, olds }) =>
      Effect.succeed(
        isResolved(news) && olds && news.slug !== olds.slug
          ? { action: "replace" as const }
          : undefined,
      ),

    reconcile: Effect.fn(function* ({ news, output }) {
      let existing =
        output?.slug && output.slug === news.slug ? yield* getBySlug(output.slug) : undefined;
      if (!existing && !output?.slug) {
        existing = yield* getBySlug(news.slug);
      }

      if (!existing) {
        existing = yield* workos.CreateAuthorizationRolesController({
          slug: news.slug,
          name: news.name,
          ...(news.description !== undefined ? { description: news.description } : {}),
          ...(news.resourceTypeSlug !== undefined
            ? { resource_type_slug: news.resourceTypeSlug }
            : {}),
        });
      }

      const slug = existing.slug ?? news.slug;
      const patch: { name?: string; description?: string } = {};
      if (existing.name !== news.name) patch.name = news.name;
      if (news.description !== undefined && existing.description !== news.description) {
        patch.description = news.description;
      }

      let current: ApiRole = existing;
      if (Object.keys(patch).length > 0) {
        current = yield* workos.UpdateAuthorizationRolesController({ slug, ...patch });
      }

      if (
        news.permissions !== undefined &&
        !sameStrings(current.permissions ?? [], news.permissions)
      ) {
        current = yield* workos.SetAuthorizationRolePermissionsControllerPermissions({
          slug,
          permissions: [...news.permissions],
        });
      }

      return toAttributes(current);
    }),

    // The WorkOS API has no delete endpoint for environment roles, so
    // destroy stops managing the role and says so instead of faking
    // deletion.
    delete: Effect.fn(function* ({ output }) {
      return yield* new WorkosConflict({
        message:
          'WorkOS environment role "' +
          output.slug +
          '" was not deleted: the WorkOS API has no delete endpoint for roles. Remove the Role resource from the stack to stop managing it; the role itself persists in the WorkOS environment (delete it in the dashboard if needed).',
      });
    }),
  });

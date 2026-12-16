import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { WorkosConflict } from "./Errors.ts";
import type { Providers } from "./Providers.ts";
import { catchNotFound, listAll } from "./Util.ts";

/**
 * Properties for creating or updating an environment-level WorkOS
 * permission (e.g. "posts:read"). Slugs are the identity: changing a
 * slug replaces the permission.
 */
export interface PermissionProps {
  /** Permission slug, e.g. "posts:read". The identity of the permission. */
  slug: string;
  /** Human-readable name. */
  name: string;
  /** Optional description. */
  description?: string;
  /**
   * Resource type slug the permission applies to. Applied at creation;
   * the WorkOS update operation does not accept it, so later changes are
   * ignored rather than failing the deploy.
   */
  resourceTypeSlug?: string;
}

/** Output attributes of a deployed WorkOS permission. */
export interface PermissionAttributes {
  /** Permission id. */
  id: string;
  /** Permission slug. */
  slug: string;
  /** Human-readable name. */
  name: string;
  /** Description when set. */
  description?: string;
  /** System permissions are managed by WorkOS and cannot be deleted. */
  system: boolean;
  /** Resource type slug the permission applies to. */
  resourceTypeSlug: string;
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link Permission.lookup}: find a permission by slug. */
export interface PermissionLookup {
  /** Permission slug to find. */
  slug: string;
}

export type Permission = Resource<
  "WorkOS.Permission",
  PermissionProps,
  PermissionAttributes,
  never,
  Providers,
  PermissionLookup
>;

/**
 * An environment-level WorkOS permission: a named access right (slug like
 * "posts:read") that roles assign to memberships and API keys.
 *
 * ### Creating a Permission
 * **Example:** A read permission roles can bundle
 * ```typescript
 * yield* WorkOS.Permission("PostsRead", {
 *   slug: "posts:read",
 *   name: "View posts",
 * });
 * ```
 *
 * @resource
 */
export const Permission = Resource<Permission>("WorkOS.Permission");

const toAttributes = (api: workos.AuthorizationPermission): PermissionAttributes => ({
  id: api.id ?? "",
  slug: api.slug ?? "",
  name: api.name ?? "",
  ...(api.description != null ? { description: api.description } : {}),
  system: api.system ?? false,
  resourceTypeSlug: api.resource_type_slug ?? "",
  createdAt: api.created_at ?? "",
  updatedAt: api.updated_at ?? "",
});

const getBySlug = (slug: string) =>
  catchNotFound(workos.AuthorizationPermissionsControllerFind({ slug }));

const readPermission = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: PermissionAttributes;
  olds?: Partial<PermissionProps>;
}) {
  const slug = output?.slug ?? olds?.slug;
  if (!slug) return undefined;
  const found = yield* getBySlug(slug);
  return found ? toAttributes(found) : undefined;
});

export const PermissionProvider = () =>
  Provider.succeed(Permission, {
    stables: ["id", "slug", "system"],

    read: readPermission,

    lookup: ({ slug }) =>
      Effect.map(getBySlug(slug), (found) => (found ? toAttributes(found) : undefined)),

    list: () =>
      Effect.map(
        listAll((after) =>
          workos.ListAuthorizationPermissionsController({
            limit: 100,
            ...(after !== undefined ? { after } : {}),
          }),
        ),
        (all) => all.map(toAttributes),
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
        existing = yield* workos.CreateAuthorizationPermissionsController({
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

      let current = existing;
      if (Object.keys(patch).length > 0) {
        current = yield* workos.UpdateAuthorizationPermissionsController({ slug, ...patch });
      }

      return toAttributes(current);
    }),

    delete: Effect.fn(function* ({ output, force }) {
      if (output.system && !force) {
        return yield* new WorkosConflict({
          message:
            'WorkOS permission "' +
            output.slug +
            '" is a system permission managed by WorkOS and cannot be deleted. Remove the Permission resource from the stack to stop managing it; the permission itself stays.',
        });
      }
      yield* catchNotFound(workos.DeleteAuthorizationPermissionsController({ slug: output.slug }));
    }),
  });

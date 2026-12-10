import * as Roles from "@distilled.cloud/braintrust/roles";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type RoleProps = Roles.CreateRoleRequest;
export type RoleAttrs = Roles.Role;

export type Role = Resource<"Braintrust.Role", RoleProps, RoleAttrs, never, Providers>;

const permKey = (p: {
  readonly permission: string;
  readonly restrict_object_type?: string | null;
}) => `${p.permission}:${p.restrict_object_type ?? ""}`;

/**
 * A Braintrust RBAC role — bundles permissions and inherited member roles that
 * can be assigned to users or groups via {@link Acl}.
 *
 * Changing `org_name` replaces the role.
 *
 * @see https://www.braintrust.dev/docs/api-reference/roles/create-role
 *
 * ### Creating a Role
 * ```typescript
 * const role = yield* Braintrust.Role("DatasetEditor", {
 *   name: "Dataset Editor",
 *   description: "Read and update datasets",
 *   member_permissions: [
 *     { permission: "read", restrict_object_type: "dataset" },
 *     { permission: "update", restrict_object_type: "dataset" },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product AccessControl
 */
export const Role = Resource<Role>("Braintrust.Role");

export const RoleProvider = () =>
  Provider.effect(
    Role,
    Effect.gen(function* () {
      const create = yield* Roles.createRole;
      const get = yield* Roles.getRoleByRoleId;
      const update = yield* Roles.updateRole;
      const del = yield* Roles.deleteRole;

      return {
        stables: ["id", "org_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.org_name !== news.org_name) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Roles.getRole.items({})).pipe(Effect.map((chunk) => Array.from(chunk))),
        read: Effect.fn(function* ({ output }) {
          if (!output?.id) return undefined;
          return yield* get({ role_id: output.id }).pipe(catchNotFound);
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ role_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          const currentPerms = observed.member_permissions ?? [];
          const desiredPerms = news.member_permissions ?? [];
          const currentPermKeys = new Set(currentPerms.map(permKey));
          const desiredPermKeys = new Set(desiredPerms.map(permKey));
          const addPerms = desiredPerms.filter((p) => !currentPermKeys.has(permKey(p)));
          const removePerms = currentPerms.filter((p) => !desiredPermKeys.has(permKey(p)));

          const currentRoles = new Set(observed.member_roles ?? []);
          const desiredRoles = new Set(news.member_roles ?? []);
          const addRoles = [...desiredRoles].filter((id) => !currentRoles.has(id));
          const removeRoles = [...currentRoles].filter((id) => !desiredRoles.has(id));

          return yield* update({
            role_id: observed.id,
            name: news.name,
            description: news.description,
            add_member_permissions: addPerms.length > 0 ? addPerms : undefined,
            remove_member_permissions: removePerms.length > 0 ? removePerms : undefined,
            add_member_roles: addRoles.length > 0 ? addRoles : undefined,
            remove_member_roles: removeRoles.length > 0 ? removeRoles : undefined,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ role_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );

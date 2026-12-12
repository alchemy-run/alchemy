import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A permission a role grants: one scope of an API (resource server). */
export interface RolePermission {
  /**
   * Identifier (audience) of the API that declares the scope, e.g. a
   * {@link ResourceServer}'s `identifier`.
   */
  resourceServerIdentifier: string;
  /** Name of the scope, e.g. `read:orders`. The API must declare it. */
  permissionName: string;
}

export interface RoleProps {
  /**
   * Name of the role, unique in the tenant. Updates in place. Alchemy
   * recognizes the roles it created by their generated name, so a role with
   * a custom name is never listed by `alchemy nuke`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * Description of the role, shown in the dashboard. When it is left out,
   * the role's description is left as it is.
   */
  description?: string;
  /**
   * Permissions (API scopes) the role grants. The list replaces the role's
   * permissions as a whole: a permission removed here is removed from the
   * role. When it is left out, the role's permissions are left as they are
   * (unless an earlier deploy set them, then they are removed).
   */
  permissions?: RolePermission[];
}

export interface RoleAttributes {
  /** ID of the role (`rol_…`). */
  roleId: string;
  /** Name of the role. */
  name: string;
  /** Description of the role. */
  description: string | undefined;
  /** Permissions (API scopes) the role grants, sorted by API identifier then scope. */
  permissions: RolePermission[];
}

/** Props for {@link Role.lookup}: find a role this stack doesn't manage. */
export type RoleLookup =
  | {
      /** The role's ID (`rol_…`). */
      roleId: string;
    }
  | {
      /** The role's name (exact match). */
      name: string;
    };

export type Role = Resource<"Auth0.Role", RoleProps, RoleAttributes, never, Providers, RoleLookup>;

/**
 * An Auth0 role for role-based access control (RBAC): a named set of
 * permissions, each a scope of an API ({@link ResourceServer}). Users and
 * groups that are assigned the role get its permissions in their access
 * tokens when the API enforces RBAC.
 *
 * Every setting updates in place, the name included. Auth0 roles carry no
 * metadata, so Alchemy recognizes the roles it created by their generated
 * name (`${app}-${id}-${stage}-<suffix>`): a role with another name is never
 * listed by `alchemy nuke`, and one found at the name is adopted only with
 * `--adopt`. Assigning the role to users is runtime data, not part of the
 * resource.
 *
 * @see https://auth0.com/docs/manage-users/access-control/rbac
 *
 * ### Creating a role
 * **Example:** Role with a generated name
 * ```typescript
 * const support = yield* Auth0.Role("Support", {
 *   description: "Customer support agents",
 * });
 * ```
 *
 * **Example:** Role with a fixed name
 * ```typescript
 * const admin = yield* Auth0.Role("Admin", {
 *   name: "admin",
 *   description: "Administrators",
 * });
 * ```
 *
 * ### Granting permissions
 * **Example:** Grant some of an API's scopes
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }, { value: "write:orders" }],
 *   enforcePolicies: true,
 *   tokenDialect: "access_token_authz",
 * });
 * const support = yield* Auth0.Role("Support", {
 *   description: "Customer support agents",
 *   permissions: [
 *     { resourceServerIdentifier: api.identifier, permissionName: "read:orders" },
 *   ],
 * });
 * ```
 *
 * ### Looking up an existing role
 * `Role.lookup` references a role Alchemy doesn't manage. It is read during
 * plan and deploy, never changed or deleted.
 *
 * **Example:** Reference a role by its name
 * ```typescript
 * const admin = Auth0.Role.lookup({ name: "admin" });
 * ```
 *
 * @resource
 * @product User Management
 */
export const Role = Resource<Role>("Auth0.Role");

type ObservedRole =
  | auth0.GetRoleResponseContent
  | auth0.CreateRoleResponseContent
  | auth0.UpdateRoleResponseContent
  | auth0.Role;

const PAGE_SIZE = 100;

const permissionKey = (permission: RolePermission): string =>
  `${permission.resourceServerIdentifier}\n${permission.permissionName}`;

const toPermissions = (
  permissions: ReadonlyArray<auth0.PermissionsResponsePayload>,
): RolePermission[] =>
  permissions.map((permission) => ({
    resourceServerIdentifier: permission.resource_server_identifier ?? "",
    permissionName: permission.permission_name ?? "",
  }));

const toPayload = (permissions: ReadonlyArray<RolePermission>): auth0.PermissionRequestPayload[] =>
  permissions.map((permission) => ({
    resource_server_identifier: permission.resourceServerIdentifier,
    permission_name: permission.permissionName,
  }));

/** Permissions without duplicates, in the order they are given. */
const uniquePermissions = (permissions: ReadonlyArray<RolePermission>): RolePermission[] => {
  const seen = new Set<string>();
  return permissions
    .map((permission) => ({
      resourceServerIdentifier: permission.resourceServerIdentifier,
      permissionName: permission.permissionName,
    }))
    .filter((permission) => {
      const key = permissionKey(permission);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

const toAttrs = (role: ObservedRole, permissions: RolePermission[]): RoleAttributes => ({
  roleId: role.id!,
  name: role.name ?? "",
  description: role.description,
  // Sorted, so the attributes don't depend on the order Auth0 lists them in.
  permissions: [...permissions].sort((a, b) =>
    permissionKey(a) < permissionKey(b) ? -1 : permissionKey(a) > permissionKey(b) ? 1 : 0,
  ),
});

/** Get a role by its ID; `undefined` when missing. */
const getRole = (roleId: string) =>
  auth0.getRole({ id: roleId }).pipe(Effect.catchTag("RoleNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of roles.
const listRoles = (filter: Pick<auth0.GetRolesRequest, "name_filter">) =>
  auth0.getRoles.items({ ...filter, per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((roles) => Array.from(roles) as auth0.Role[]),
  );

/** The tenant role with exactly this name (`name_filter` is a case-insensitive match). */
const findByName = Effect.fn(function* (name: string) {
  const roles = yield* listRoles({ name_filter: name });
  return roles.find(
    (role) => role.id !== undefined && role.name === name && role.type !== "organization",
  );
});

// Without `include_totals`, every page is a bare array of permissions.
const observePermissions = (roleId: string) =>
  auth0.getRolePermission.items({ id: roleId, per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((permissions) =>
      toPermissions(Array.from(permissions) as auth0.PermissionsResponsePayload[]),
    ),
  );

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: RoleProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (roleId: string | undefined, name: string) {
  if (roleId !== undefined) {
    const byId = yield* getRole(roleId);
    if (byId !== undefined) return { role: byId as ObservedRole, byId: true };
  }
  const byName = yield* findByName(name);
  return byName === undefined ? undefined : { role: byName as ObservedRole, byId: false };
});

/**
 * The permissions the role must hold, or `undefined` when the props leave
 * them alone. Permissions an earlier deploy set and the props no longer do
 * are removed.
 */
const desiredPermissions = (
  news: RoleProps,
  olds: RoleProps | undefined,
): RolePermission[] | undefined =>
  news.permissions !== undefined
    ? uniquePermissions(news.permissions)
    : olds?.permissions !== undefined
      ? []
      : undefined;

export const RoleProvider = () =>
  Provider.succeed(Role, {
    stables: ["roleId"],
    // A role's permissions reference APIs: delete the role first.
    nuke: { dependsOn: ["Auth0.ResourceServer"] },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Name, description and permissions all update in place.
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const role = "roleId" in props ? yield* getRole(props.roleId) : yield* findByName(props.name);
      if (role === undefined || role.id === undefined) return undefined;
      return toAttrs(role, yield* observePermissions(role.id));
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.roleId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.role, yield* observePermissions(found.role.id!));
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the role is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.roleId === found.role.id) ||
        found.role.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const roles = yield* listRoles({});
      // `permissions` is left empty: nuke only needs the ID to delete.
      return roles
        .filter(
          (role) =>
            role.id !== undefined &&
            role.type !== "organization" &&
            hasPhysicalNameShape(role.name),
        )
        .map((role) => toAttrs(role, []));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name } = yield* identityOf(id, news);
      const desired = desiredPermissions(news, olds);

      // Observe: by the ID in state, else by the name.
      let role: ObservedRole | undefined = (yield* observe(output?.roleId, name))?.role;
      let observed: RolePermission[] | undefined;

      // Ensure: create with the name and description. Role names are unique
      // in the tenant: a concurrent create answers 409, observe the winner.
      if (role === undefined) {
        const created = yield* auth0
          .createRole({
            name,
            ...(news.description !== undefined ? { description: news.description } : {}),
          })
          .pipe(
            Effect.map((made) => ({ role: made as ObservedRole, fresh: true })),
            Effect.catchTag("Conflict", (conflict) =>
              findByName(name).pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({ role: found as ObservedRole, fresh: false }),
                ),
              ),
            ),
          );
        role = created.role;
        // A role this call created holds no permissions yet.
        if (created.fresh) observed = [];
      }
      const roleId = role.id!;

      // Sync name and description: PATCH only what differs.
      const changed: { name?: string; description?: string } = {};
      if (role.name !== name) changed.name = name;
      if (news.description !== undefined && role.description !== news.description) {
        changed.description = news.description;
      }
      if (Object.keys(changed).length > 0) {
        role = yield* auth0.updateRole({ id: roleId, ...changed });
      }

      // Sync permissions against what the role holds in Auth0.
      observed ??= yield* observePermissions(roleId);
      let permissions = observed;
      if (desired !== undefined) {
        const want = new Set(desired.map(permissionKey));
        const have = new Set(observed.map(permissionKey));
        const added = desired.filter((permission) => !have.has(permissionKey(permission)));
        const removed = observed.filter((permission) => !want.has(permissionKey(permission)));
        if (added.length > 0) {
          yield* auth0.postRolePermissionAssignment({
            id: roleId,
            permissions: toPayload(added),
          });
        }
        if (removed.length > 0) {
          yield* auth0.deleteRolePermissionAssignment({
            id: roleId,
            permissions: toPayload(removed),
          });
        }
        permissions = desired;
      }
      return toAttrs(role, permissions);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 404 for a role that is already gone.
      yield* auth0
        .deleteRole({ id: output.roleId })
        .pipe(Effect.catchTag("RoleNotFound", () => Effect.void));
    }),
  });

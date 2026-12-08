import * as roles from "@distilled.cloud/daytona/v2/roles";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import { rejectV0State } from "./internal/V0State.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationRoleProps {
  /** Organization the role belongs to. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Role display name (1-64 chars). If omitted, generated from stack, stage, and logical ID. Updated in place. */
  name?: string;
  /** Role purpose description. Updated in place. */
  description?: string;
  /** Organization-scoped permissions granted by the role. Updated in place. */
  organizationPermissions?: string[];
  /** Project-scoped permissions granted by the role. Updated in place. */
  projectPermissions?: string[];
}

export interface OrganizationRoleAttributes {
  /** Role ID. */
  roleId: string;
  /** Organization ID. */
  orgId: string;
  /** Role display name. */
  name: string;
  /** Role description. */
  description: string;
  /** Role kind (`custom` or `built_in`). */
  kind: roles.OrganizationRoleKind;
  /** Organization-scoped permissions. */
  organizationPermissions: string[];
  /** Project-scoped permissions. */
  projectPermissions: string[];
  /** Combined permissions list. */
  permissions: string[];
}

export type OrganizationRole = Resource<
  "Daytona.OrganizationRole",
  OrganizationRoleProps,
  OrganizationRoleAttributes,
  never,
  Providers
>;

/**
 * A custom role in a Daytona organization, grouping organization and
 * project permissions to assign to members ({@link OrganizationMember}),
 * invitations ({@link OrganizationInvitation}), or service accounts
 * ({@link ServiceAccount}).
 *
 * ### Creating a Custom Role
 * **Example:** Sandbox-only developer role
 * ```typescript
 * export const SandboxDev = Daytona.OrganizationRole("SandboxDev", {
 *   name: "Sandbox Developer",
 *   description: "Can manage sandboxes and volumes without changing org settings",
 *   organizationPermissions: [],
 *   projectPermissions: ["read:sandboxes", "write:sandboxes", "read:volumes"],
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationRole = declarable<OrganizationRole>()(
  Resource<OrganizationRole>("Daytona.OrganizationRole"),
);

const toAttributes = (orgId: string, r: roles.OrganizationRole): OrganizationRoleAttributes => ({
  roleId: r.id,
  orgId,
  name: r.name,
  description: r.description,
  kind: r.kind,
  organizationPermissions: r.organization_permissions,
  projectPermissions: r.project_permissions,
  permissions: r.permissions,
});

const cpAuth = withControlPlaneAuth("Daytona.OrganizationRole");

const getById = (orgId: string, roleId: string) =>
  cpAuth(
    roles
      .getOrganizationRole({ org_id: orgId, role_id: roleId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

const findByName = (orgId: string, name: string) =>
  cpAuth(
    roles
      .listOrganizationRoles({ org_id: orgId })
      .pipe(
        Effect.map((res) =>
          res.roles.find((r) => r.kind === "custom" && r.name.toLowerCase() === name.toLowerCase()),
        ),
      ),
  );

const sorted = (items: ReadonlyArray<string>) => [...new Set(items)].sort();

export const OrganizationRoleProvider = () =>
  Provider.effect(
    OrganizationRole,
    Effect.succeed({
      stables: ["roleId", "orgId", "kind"],
      list: Effect.fn(function* () {
        const orgId = yield* organizationIdFor(undefined);
        const res = yield* cpAuth(roles.listOrganizationRoles({ org_id: orgId }));
        return res.roles.filter((r) => r.kind === "custom").map((r) => toAttributes(orgId, r));
      }),
      diff: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationRole", output, "orgId");
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as OrganizationRoleProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        yield* rejectV0State("Daytona.OrganizationRole", output, "orgId");
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const name = yield* resolveName(id, olds?.name, output?.name, 64);
        const found =
          (output ? yield* getById(orgId, output.roleId) : undefined) ??
          (yield* findByName(orgId, name));
        if (found === undefined) return undefined;
        const attrs = toAttributes(orgId, found);
        const isSameId = output !== undefined && found.id === output.roleId;
        return (yield* isOwnedName(id, found.name, isSameId, 64))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "roleId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        yield* rejectV0State("Daytona.OrganizationRole", output, "orgId");
        const orgId = yield* organizationIdFor(news.organization);
        const name = yield* resolveName(id, news.name, output?.name, 64);
        const orgPerms = news.organizationPermissions ?? [];
        const projPerms = news.projectPermissions ?? [];
        const description = news.description ?? "";

        const ownedByName = yield* isOwnedName(id, name, false, 64);
        let current =
          (output ? yield* getById(orgId, output.roleId) : undefined) ??
          (ownedByName ? yield* findByName(orgId, name) : undefined);
        if (current === undefined) {
          current = yield* cpAuth(
            roles.createOrganizationRole({
              org_id: orgId,
              name,
              description,
              organization_permissions: orgPerms,
              project_permissions: projPerms,
            }),
          );
        }

        if (
          current.name !== name ||
          (current.description ?? "") !== description ||
          !deepEqual(sorted(current.organization_permissions), sorted(orgPerms)) ||
          !deepEqual(sorted(current.project_permissions), sorted(projPerms))
        ) {
          const updated = yield* cpAuth(
            roles.updateOrganizationRole({
              org_id: orgId,
              role_id: current.id,
              name,
              description,
              organization_permissions: orgPerms,
              project_permissions: projPerms,
            }),
          );
          current = updated.role;
        }

        return toAttributes(orgId, current);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.OrganizationRole", output, "orgId");
        yield* cpAuth(
          roles
            .deleteOrganizationRole({ org_id: output.orgId, role_id: output.roleId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );

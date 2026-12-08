import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { Artifacts } from "alchemy/Artifacts";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import { rejectV0State } from "./internal/V0State.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationMemberProps {
  /** Organization the member belongs to. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** User ID of the existing organization member. Changing replaces. */
  userId: string;
  /** Complete set of role identifiers assigned to this member (at least one). Updated in place. */
  roles: string[];
  /**
   * Remove the member from the organization on destroy. By default (`false`),
   * destroy restores the roles the member held before Alchemy first changed
   * them rather than kicking the person out of the organization.
   * @default false
   */
  removeOnDestroy?: boolean;
}

export interface OrganizationMemberAttributes {
  /** Organization ID. */
  orgId: string;
  /** Member user ID. */
  userId: string;
  /** Member email address. */
  email: string;
  /** Member display name, if available. */
  name: string | undefined;
  /** Assigned role identifiers. */
  roles: string[];
  /** Effective organization permissions. */
  orgPermissions: string[];
  /** When the user joined the organization. */
  joinedAt: string;
  /** Roles held before Alchemy first updated this member; restored on destroy. */
  originalRoles: string[];
  /** Whether destroy removes the member from the organization. */
  removeOnDestroy: boolean;
}

export type OrganizationMember = Resource<
  "Daytona.OrganizationMember",
  OrganizationMemberProps,
  OrganizationMemberAttributes,
  never,
  Providers
>;

/** The user is not currently a member of the organization (invite them first). */
export class OrganizationMemberNotFound extends Data.TaggedError(
  "Daytona.OrganizationMemberNotFound",
)<{
  readonly orgId: string;
  readonly userId: string;
}> {
  override get message() {
    return `User ${this.userId} is not a member of Daytona organization ${this.orgId}`;
  }
}

/**
 * Manages the role assignments of an existing member in a Daytona
 * organization. By default, destroying restores the roles the member held
 * before Alchemy changed them; set `removeOnDestroy: true` to remove the
 * member from the organization on destroy.
 *
 * Daytona refuses any change to the signed-in user's own membership
 * (`Forbidden`), so manage other members; declaring yourself with the roles
 * you already hold changes nothing.
 *
 * ### Managing Member Roles
 * **Example:** Assign a custom role to a team member
 * ```typescript
 * import { SandboxDev } from "./project.ts";
 *
 * const role = yield* SandboxDev;
 * const alice = yield* Daytona.OrganizationMember("Alice", {
 *   userId: "usr_123",
 *   roles: [role.roleId],
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationMember = declarable<OrganizationMember>()(
  Resource<OrganizationMember>("Daytona.OrganizationMember"),
);

const sorted = (items: ReadonlyArray<string>) => [...new Set(items)].sort();

const toAttributes = (
  orgId: string,
  m: organizations.OrganizationMember,
  originalRoles: string[],
  removeOnDestroy: boolean,
): OrganizationMemberAttributes => ({
  orgId,
  userId: m.user_id,
  email: m.email,
  name: m.name ?? undefined,
  roles: sorted(m.roles),
  orgPermissions: m.org_permissions,
  joinedAt: m.joined_at,
  originalRoles,
  removeOnDestroy,
});

const cpAuth = withControlPlaneAuth("Daytona.OrganizationMember");

const findMember = (orgId: string, userId: string) =>
  cpAuth(
    organizations.listMembers.items({ org_id: orgId }).pipe(
      Stream.filter((m) => m.user_id === userId),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const OrganizationMemberProvider = () =>
  Provider.effect(
    OrganizationMember,
    Effect.succeed({
      stables: ["orgId", "userId", "joinedAt", "originalRoles"],
      nuke: { skip: true },
      diff: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationMember", output, "orgId");
        if (output === undefined) return undefined;
        const props = news as OrganizationMemberProps;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: join the new one, and leave (and restore) the old.
        if (
          parentPending(props.organization) ||
          ((props.organization === undefined || isResolved(props.organization)) &&
            (yield* movesOrganization(props.organization, output))) ||
          (isResolved(props.userId) && props.userId !== output.userId)
        ) {
          return { action: "replace" } as const;
        }
        // Escalating from non-destructive restore-only mode to destructive
        // `removeOnDestroy: true` requires going through `read` / `Unowned` so
        // both resource-scoped `.pipe(adopt(true))` and `--adopt` are honored,
        // even when `roles` or `removeOnDestroy` is an unresolved upstream output.
        if (
          !output.removeOnDestroy &&
          (!isResolved(props.removeOnDestroy) || (props.removeOnDestroy ?? false))
        ) {
          return { action: "replace", deleteFirst: true } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        yield* rejectV0State("Daytona.OrganizationMember", output, "orgId");
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const userId = output?.userId ?? olds?.userId;
        if (userId === undefined) return undefined;
        const found = yield* findMember(orgId, userId);
        if (found === undefined) return undefined;
        const samePrevious =
          previous !== undefined && previous.orgId === orgId && previous.userId === userId;
        const baselineRoles =
          output?.originalRoles ??
          (samePrevious ? previous.originalRoles : undefined) ??
          sorted(found.roles);
        if (output === undefined && samePrevious) {
          // Stash the prior baseline in the per-FQN run artifact bag so `reconcile`
          // keeps it across a delete-first replacement even when `retain()` skips
          // tearing down the previous generation.
          const artifacts = yield* Artifacts;
          yield* artifacts.set("baselineRoles", {
            orgId,
            userId,
            roles: previous.originalRoles,
          });
        }
        const removeOnDestroy = output?.removeOnDestroy ?? olds?.removeOnDestroy ?? false;
        const attrs = toAttributes(orgId, found, baselineRoles, removeOnDestroy);
        if (output !== undefined) return attrs;
        if (samePrevious && (!removeOnDestroy || previous.removeOnDestroy)) {
          return attrs;
        }
        // Default capture-and-restore (`removeOnDestroy: false`) is non-destructive;
        // acquiring deletion rights (`removeOnDestroy: true`) requires explicit adoption.
        return removeOnDestroy ? Unowned(attrs) : attrs;
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationMember", output, "orgId");
        const orgId = yield* organizationIdFor(news.organization);
        let current = yield* findMember(orgId, news.userId);
        if (current === undefined) {
          return yield* new OrganizationMemberNotFound({ orgId, userId: news.userId });
        }
        let baselineRoles = output?.originalRoles;
        if (baselineRoles === undefined) {
          const artifacts = yield* Artifacts;
          const stashed = yield* artifacts.get<{
            readonly orgId: string;
            readonly userId: string;
            readonly roles: string[];
          }>("baselineRoles");
          if (stashed !== undefined && stashed.orgId === orgId && stashed.userId === news.userId) {
            baselineRoles = stashed.roles;
          }
        }
        const originalRoles = baselineRoles ?? sorted(current.roles);
        const desiredRoles = sorted(news.roles);
        if (!deepEqual(sorted(current.roles), desiredRoles)) {
          current = yield* cpAuth(
            organizations.updateMember({
              org_id: orgId,
              user_id: news.userId,
              roles: desiredRoles,
            }),
          );
        }
        return toAttributes(orgId, current, originalRoles, news.removeOnDestroy ?? false);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.OrganizationMember", output, "orgId");
        if (output.removeOnDestroy) {
          yield* cpAuth(
            organizations
              .removeMember({ org_id: output.orgId, user_id: output.userId })
              .pipe(Effect.catchTag("NotFound", () => Effect.void)),
          );
          return;
        }
        if (output.originalRoles.length === 0) return;
        // Observe before restoring: skip the call when the member already holds
        // the original roles (Daytona refuses any change to the caller's own
        // membership, even a no-op one) or has left the organization.
        const current = yield* findMember(output.orgId, output.userId).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );
        if (
          current === undefined ||
          deepEqual(sorted(current.roles), sorted(output.originalRoles))
        ) {
          return;
        }
        yield* cpAuth(
          organizations
            .updateMember({
              org_id: output.orgId,
              user_id: output.userId,
              roles: output.originalRoles,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );

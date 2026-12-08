import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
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

export interface OrganizationInvitationProps {
  /** Organization to invite into. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Email address to invite. Changing replaces. */
  email: string;
  /** Role identifiers granted upon acceptance (defaults to `["developer"]`). Changing replaces. */
  roles?: string[];
}

export interface OrganizationInvitationAttributes {
  /** Invitation ID. */
  invitationId: string;
  /** Organization ID. */
  orgId: string;
  /** Invited email address. */
  email: string;
  /** Role identifiers granted upon acceptance. */
  roles: string[];
  /** Invitation status (`pending`, `declined`, `expired`). */
  status: organizations.InvitationStatus;
  /** Acceptance URL when not delivered by email. Anyone holding it can accept, so it is redacted. */
  acceptUrl: Redacted.Redacted<string> | undefined;
  /** When the invitation expires. */
  expiresAt: string;
  /** When the invitation was created. */
  createdAt: string;
}

export type OrganizationInvitation = Resource<
  "Daytona.OrganizationInvitation",
  OrganizationInvitationProps,
  OrganizationInvitationAttributes,
  never,
  Providers
>;

/**
 * Invites a user by email to a Daytona organization with the specified
 * roles. Destroying revokes the pending invitation.
 *
 * ### Inviting a Teammate
 * **Example:** Invite a developer to the organization
 * ```typescript
 * export const BobInvite = Daytona.OrganizationInvitation("BobInvite", {
 *   email: "bob@acme.dev",
 *   roles: ["developer"],
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationInvitation = declarable<OrganizationInvitation>()(
  Resource<OrganizationInvitation>("Daytona.OrganizationInvitation"),
);

const toAttributes = (
  inv: organizations.Invitation | organizations.CreateInvitationResponse,
): OrganizationInvitationAttributes => ({
  invitationId: inv.id,
  orgId: inv.org_id,
  email: inv.email,
  roles: inv.roles,
  status: inv.status,
  acceptUrl: "accept_url" in inv && inv.accept_url ? Redacted.make(inv.accept_url) : undefined,
  expiresAt: inv.expires_at,
  createdAt: inv.created_at,
});

const cpAuth = withControlPlaneAuth("Daytona.OrganizationInvitation");

const findInvitationById = (orgId: string, invitationId: string) =>
  cpAuth(
    organizations.listOrgInvitations.items({ org_id: orgId }).pipe(
      Stream.filter((inv) => inv.id === invitationId && inv.status === "pending"),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

const findPendingInvitation = (orgId: string, email: string) =>
  cpAuth(
    organizations.listOrgInvitations.items({ org_id: orgId }).pipe(
      Stream.filter(
        (inv) => inv.status === "pending" && inv.email.toLowerCase() === email.toLowerCase(),
      ),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

const sorted = (items: ReadonlyArray<string>) => [...new Set(items)].sort();

export const OrganizationInvitationProvider = () =>
  Provider.effect(
    OrganizationInvitation,
    Effect.succeed({
      stables: ["invitationId", "orgId", "email", "createdAt"],
      list: Effect.fn(function* () {
        const orgId = yield* organizationIdFor(undefined);
        const all = yield* cpAuth(
          organizations.listOrgInvitations.items({ org_id: orgId }).pipe(Stream.runCollect),
        );
        return Array.from(all)
          .filter((inv) => inv.status === "pending")
          .map(toAttributes);
      }),
      diff: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationInvitation", output, "orgId");
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as OrganizationInvitationProps;
        if (parentPending(props.organization)) {
          return { action: "replace", deleteFirst: true } as const;
        }
        if (!isResolved(news)) return undefined;
        const desiredRoles = news.roles ?? ["developer"];
        if (
          (yield* movesOrganization(news.organization, output)) ||
          news.email.toLowerCase() !== output.email.toLowerCase() ||
          !deepEqual(sorted(desiredRoles), sorted(output.roles))
        ) {
          return { action: "replace", deleteFirst: true } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        yield* rejectV0State("Daytona.OrganizationInvitation", output, "orgId");
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const email = output?.email ?? olds?.email;
        const byId = output ? yield* findInvitationById(orgId, output.invitationId) : undefined;
        const found =
          byId ?? (email !== undefined ? yield* findPendingInvitation(orgId, email) : undefined);
        if (found === undefined) return undefined;
        const isSameId = output !== undefined && found.id === output.invitationId;
        const attrs = {
          ...toAttributes(found),
          acceptUrl: isSameId ? output.acceptUrl : undefined,
        };
        return isSameId ? attrs : unownedUnlessPrevious(attrs, previous, "invitationId");
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationInvitation", output, "orgId");
        const orgId = yield* organizationIdFor(news.organization);
        // Only reuse an invite whose ID is already tracked (prior state or explicit `--adopt`);
        // never silently adopt a racing foreign invite for the same email.
        const existing = output ? yield* findInvitationById(orgId, output.invitationId) : undefined;
        if (existing !== undefined && existing.status === "pending") {
          return { ...toAttributes(existing), acceptUrl: output?.acceptUrl };
        }
        const created = yield* cpAuth(
          organizations.createInvitation({
            org_id: orgId,
            email: news.email,
            roles: news.roles,
          }),
        );
        return toAttributes(created);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.OrganizationInvitation", output, "orgId");
        yield* cpAuth(
          organizations
            .revokeInvitation({ org_id: output.orgId, invitation_id: output.invitationId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );

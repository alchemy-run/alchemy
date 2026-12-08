import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createOrgs } from "./fixtures/orgs.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.OrganizationInvitation.test");

/** The organization, or `undefined` once it is deleted (read out of band). */
const findOrg = (orgId: string) =>
  cp(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

/** The organization's pending invitations, as `email:roles` rows. */
const pending = (orgId: string) =>
  cp(organizations.listOrgInvitations.items({ org_id: orgId }).pipe(Stream.runCollect)).pipe(
    Effect.map((all) =>
      Array.from(all)
        .filter((i) => i.status === "pending")
        .map((i) => ({ id: i.id, email: i.email, roles: [...i.roles].sort() })),
    ),
  );

const app = (email: string, roles: string[]) =>
  Effect.gen(function* () {
    // A personal organization can't have members, and a full one refuses new
    // invitations (`LimitExceeded`, max_members), so invite into an
    // organization of the stack's own: it starts with one member and no cap.
    const org = yield* DaytonaV2.Organization("InviteOrg", {});
    const invite = yield* DaytonaV2.OrganizationInvitation("Invite", {
      organization: org,
      email,
      roles,
    });
    return { org, invite };
  });

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// The address is on example.com (reserved, never delivered) and derived from the stage.
test.provider.skipIf(!createOrgs)(
  "invite a member with a built-in role, replace the invitation on a role change, revoke it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const email = `alchemy-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}@example.com`;
      const first = yield* stack.deploy(app(email, ["read-only"]));
      expect(first.invite.email).toBe(email);
      expect(first.invite.status).toBe("pending");
      expect(first.invite.orgId).toBe(first.org.orgId);
      expect(yield* pending(first.org.orgId)).toEqual([
        { id: first.invite.invitationId, email, roles: ["read-only"] },
      ]);

      // Unchanged props keep the invitation.
      const again = yield* stack.deploy(app(email, ["read-only"]));
      expect(again.invite.invitationId).toBe(first.invite.invitationId);

      // Roles are fixed on an invitation, so a change revokes it and invites again.
      const second = yield* stack.deploy(app(email, ["developer"]));
      expect(second.invite.roles).toEqual(["developer"]);
      const rows = yield* pending(first.org.orgId);
      expect(rows.map((r) => [r.email, r.roles])).toEqual([[email, ["developer"]]]);

      // Removing the invitation from the stack revokes it (the organization stays).
      yield* stack.deploy(DaytonaV2.Organization("InviteOrg", {}));
      expect(yield* pending(first.org.orgId)).toEqual([]);

      yield* stack.destroy();
      expect(yield* findOrg(first.org.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

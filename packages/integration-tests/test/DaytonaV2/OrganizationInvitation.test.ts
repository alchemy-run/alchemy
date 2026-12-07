import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const pending = (orgId: string) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.OrganizationInvitation.test")(
    organizations.listOrgInvitations.items({ org_id: orgId }).pipe(Stream.runCollect),
  ).pipe(Effect.map((all) => Array.from(all).map((i) => i.email)));

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// A pending invitation counts against the plan's member limit, which a full
// organization hits (`LimitExceeded`, max_members), so this runs only with
// DAYTONA_TEST_INVITATIONS=1 on an organization with a free seat. The address is
// on example.com (reserved, never delivered) and derived from the stage.
test.provider.skipIf(!process.env.DAYTONA_TEST_INVITATIONS)(
  "invite a member with a built-in role, revoke the invitation on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const email = `alchemy-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}@example.com`;
      const invite = yield* stack.deploy(
        DaytonaV2.OrganizationInvitation("Invite", { email, roles: ["read-only"] }),
      );
      expect(invite.email).toBe(email);
      expect(yield* pending(invite.orgId)).toContain(email);

      yield* stack.destroy();
      expect(yield* pending(invite.orgId)).not.toContain(email);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

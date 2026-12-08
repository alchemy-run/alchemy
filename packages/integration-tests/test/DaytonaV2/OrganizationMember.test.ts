import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Forbidden } from "@distilled.cloud/daytona/v2/Errors";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createOrgs } from "./fixtures/orgs.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.OrganizationMember.test");

const members = (orgId: string) =>
  cp(organizations.listMembers.items({ org_id: orgId }).pipe(Stream.runCollect)).pipe(
    Effect.map((all) =>
      Array.from(all, (m) => ({ userId: m.user_id, roles: [...m.roles].sort() })),
    ),
  );

const rolesOf = (orgId: string, userId: string) =>
  members(orgId).pipe(Effect.map((all) => all.find((m) => m.userId === userId)?.roles));

/** The organization, or `undefined` once it is deleted (read out of band). */
const findOrg = (orgId: string) =>
  cp(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

// A new organization's only member is the signed-in caller, an admin. Daytona
// refuses any change to the caller's own membership (`Forbidden`), so these
// tests manage the caller with the roles it already holds.
const withMe = (userId: string | undefined, roles: string[]) =>
  Effect.gen(function* () {
    const org = yield* DaytonaV2.Organization("MemberOrg", {});
    const me =
      userId === undefined
        ? undefined
        : yield* DaytonaV2.OrganizationMember("Me", { organization: org, userId, roles });
    return { org, me };
  });

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
test.provider.skipIf(!createOrgs)(
  "manage an existing member with the roles they hold, leave them unchanged on removal",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { org } = yield* stack.deploy(withMe(undefined, []));
      const [caller] = yield* members(org.orgId);
      expect(caller?.roles).toEqual(["admin"]);
      const userId = caller!.userId;

      const managed = yield* stack.deploy(withMe(userId, ["admin"]));
      expect(managed.me?.userId).toBe(userId);
      expect(managed.me?.roles).toEqual(["admin"]);
      expect(managed.me?.originalRoles).toEqual(["admin"]);
      expect(managed.me?.removeOnDestroy).toBe(false);

      const again = yield* stack.deploy(withMe(userId, ["admin"]));
      expect(again.me?.joinedAt).toBe(managed.me?.joinedAt);

      // Removing the resource restores the original roles, which the member
      // already holds, so the member stays as they are.
      yield* stack.deploy(withMe(undefined, []));
      expect(yield* rolesOf(org.orgId, userId)).toEqual(["admin"]);

      yield* stack.destroy();
      expect(yield* findOrg(org.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(!createOrgs)(
  "changing the caller's own roles is refused with Forbidden",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { org } = yield* stack.deploy(withMe(undefined, []));
      const [caller] = yield* members(org.orgId);
      const userId = caller!.userId;

      const refused = yield* stack.deploy(withMe(userId, ["admin", "developer"])).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(Forbidden);
      expect(refused).toMatchObject({ message: "cannot change your own membership" });
      expect(yield* rolesOf(org.orgId, userId)).toEqual(["admin"]);

      yield* stack.destroy();
      expect(yield* findOrg(org.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// Changing another member's roles needs a second user. Set
// DAYTONA_TEST_MEMBER_USER_ID to a member of the session's organization (or of
// DAYTONA_TEST_MEMBER_ORG_ID) other than the caller to run the full lifecycle.
const otherUserId = process.env.DAYTONA_TEST_MEMBER_USER_ID;
const otherOrgId = process.env.DAYTONA_TEST_MEMBER_ORG_ID;

test.provider.skipIf(!otherUserId || !createOrgs)(
  "change another member's roles in place, restore their original roles on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const userId = otherUserId!;
      const organization = otherOrgId === undefined ? undefined : { orgId: otherOrgId };
      const member = (roles: string[]) =>
        DaytonaV2.OrganizationMember("Other", { organization, userId, roles });

      // The first deploy records the roles they held, then assigns the new ones.
      const first = yield* stack.deploy(member(["read-only"]));
      expect(first.roles).toEqual(["read-only"]);
      expect(yield* rolesOf(first.orgId, userId)).toEqual(["read-only"]);
      const original = first.originalRoles;

      const changed = yield* stack.deploy(member(["developer"]));
      expect(changed.originalRoles).toEqual(original);
      expect(yield* rolesOf(first.orgId, userId)).toEqual(["developer"]);

      yield* stack.destroy();
      expect(yield* rolesOf(first.orgId, userId)).toEqual(original);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

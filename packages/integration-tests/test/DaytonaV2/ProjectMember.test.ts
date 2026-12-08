import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as projects from "@distilled.cloud/daytona/v2/projects";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createOrgs } from "./fixtures/orgs.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.ProjectMember.test");

const projectMembers = (projectId: string) =>
  cp(projects.listProjectMembers.items({ project_id: projectId }).pipe(Stream.runCollect)).pipe(
    Effect.map((all) => Array.from(all, (m) => ({ userId: m.user_id, implicit: m.implicit }))),
  );

/** The organization, or `undefined` once it is deleted (read out of band). */
const findOrg = (orgId: string) =>
  cp(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// A new organization's only member is the signed-in caller, an admin, and an
// admin reaches every project of the organization. Granting the caller a
// project is accepted, and the membership reports itself as implicit.
test.provider.skipIf(!createOrgs)(
  "grant an organization admin a project: the membership stays implicit, destroy keeps their access",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const base = Effect.gen(function* () {
        const org = yield* DaytonaV2.Organization("MemberOrg", {});
        const project = yield* DaytonaV2.Project("MemberProject", { organization: org });
        return { org, project };
      });
      const { org } = yield* stack.deploy(base);
      const all = yield* cp(
        organizations.listMembers.items({ org_id: org.orgId }).pipe(Stream.runCollect),
      );
      const userId = Array.from(all)[0]!.user_id;

      const granted = yield* stack.deploy(
        Effect.gen(function* () {
          const { org, project } = yield* base;
          const member = yield* DaytonaV2.ProjectMember("Me", { project, userId });
          return { org, project, member };
        }),
      );
      expect(granted.member.projectId).toBe(granted.project.projectId);
      expect(granted.member.userId).toBe(userId);
      expect(granted.member.implicit).toBe(true);
      expect(yield* projectMembers(granted.project.projectId)).toContainEqual({
        userId,
        implicit: true,
      });

      // Removing the grant leaves the admin's own access in place.
      yield* stack.deploy(base);
      expect(yield* projectMembers(granted.project.projectId)).toContainEqual({
        userId,
        implicit: true,
      });

      yield* stack.destroy();
      expect(yield* findOrg(org.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// An explicit grant needs a second user without an organization-wide role. Set
// DAYTONA_TEST_MEMBER_USER_ID to such a member of the session's organization
// (or of DAYTONA_TEST_MEMBER_ORG_ID) to run the full lifecycle.
const otherUserId = process.env.DAYTONA_TEST_MEMBER_USER_ID;
const otherOrgId = process.env.DAYTONA_TEST_MEMBER_ORG_ID;

test.provider.skipIf(!otherUserId || !createOrgs)(
  "grant another member a project explicitly, revoke it on removal",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const userId = otherUserId!;
      const organization = otherOrgId === undefined ? undefined : { orgId: otherOrgId };
      const base = DaytonaV2.Project("GrantProject", { organization });

      const granted = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* base;
          const member = yield* DaytonaV2.ProjectMember("Other", { project, userId });
          return { project, member };
        }),
      );
      expect(granted.member.implicit).toBe(false);
      expect(granted.member.addedAt).toBeDefined();
      expect(yield* projectMembers(granted.project.projectId)).toContainEqual({
        userId,
        implicit: false,
      });

      yield* stack.deploy(base);
      expect(
        (yield* projectMembers(granted.project.projectId)).some(
          (m) => m.userId === userId && !m.implicit,
        ),
      ).toBe(false);

      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
